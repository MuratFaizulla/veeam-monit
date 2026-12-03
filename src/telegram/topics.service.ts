import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';
import { SEVERITY_TOPIC_COLOR, topicName } from './format';
import { RichMessage } from './rich';
import { TelegramStateStore } from './state.store';
import { outcomeOf, TelegramTransportService } from './transport.service';
import { NotificationSeverity, TelegramChat, TelegramDestination } from './types';

interface ForumTopic {
  message_thread_id: number;
  name: string;
}

/**
 * Maps a human topic name onto a forum `message_thread_id`.
 *
 * This is the piece that was missing: in a forum supergroup a sendMessage
 * without `message_thread_id` always lands in General, which is why every
 * alert ended up in one thread. The Bot API has no method to list topics, so
 * the mapping can only be built from two sources — topics the bot creates
 * itself, and topics it sees in incoming updates — and it must be persisted,
 * or a restart would create a second "Failed" topic next to the first one.
 */
@Injectable()
export class TelegramTopicsService {
  private readonly logger = new Logger(TelegramTopicsService.name);
  private readonly config: AppConfig['telegram'];
  /** Chats where Telegram refused to create a topic, so one missing right is not asked again per event. */
  private readonly creationBlocked = new Set<string>();
  /** In-flight createForumTopic calls, keyed by chat+name, to avoid duplicates. */
  private readonly creating = new Map<string, Promise<number | undefined>>();

  constructor(
    config: ConfigService,
    private readonly transport: TelegramTransportService,
    private readonly store: TelegramStateStore,
  ) {
    this.config = config.getOrThrow<AppConfig['telegram']>('telegram');
  }

  /**
   * Resolves the address to post to. A non-forum chat, an unnamed topic or a
   * chat where the bot may not manage topics all fall back to General, which
   * keeps delivery working while an administrator fixes the rights.
   */
  async destination(chat: TelegramChat, topic: string | null): Promise<TelegramDestination> {
    const chatId = String(chat.id);
    if (!topic || !chat.is_forum) return { chatId };

    const name = topicName(topic);
    const known = this.store.threadId(chatId, name);
    if (known !== undefined) return { chatId, threadId: known, topic: name };

    if (!this.config.createTopics || this.creationBlocked.has(chatId)) return { chatId };

    const threadId = await this.create(chat, name);
    return threadId === undefined ? { chatId } : { chatId, threadId, topic: name };
  }

  private async create(chat: TelegramChat, name: string): Promise<number | undefined> {
    const chatId = String(chat.id);
    const key = `${chatId}|${name}`;
    const inFlight = this.creating.get(key);
    if (inFlight) return inFlight;

    const pending = this.transport
      .ask<ForumTopic>('createForumTopic', {
        chat_id: chatId,
        name,
        icon_color: this.iconColor(name),
      })
      .then((created) => {
        if (created.outcome === 'done') {
          const threadId = created.result.message_thread_id;
          this.remember(chatId, name, threadId);
          this.logger.log(`Created Telegram topic "${name}" (${threadId}) in ${chatId}`);
          return threadId;
        }
        // Only a refusal shuts creation in the chat: rights missing, or not a
        // forum, which stays so until somebody changes it. Any failure used
        // to, and one 429 sent every new job's alerts to General until a
        // restart. A chat the bot was removed from is the sender's to let go.
        if (created.outcome === 'refused') {
          this.creationBlocked.add(chatId);
          this.logger.error(
            `Cannot create Telegram topics in ${chatId} (${created.error.message}). Grant the bot "Manage topics" or pre-create them; alerts go to General meanwhile.`,
          );
        } else {
          this.logger.warn(`Telegram topic "${name}" was not created in ${chatId} (${created.error.message}); this message goes to General, the next one tries again`);
        }
        return undefined;
      })
      .finally(() => this.creating.delete(key));

    this.creating.set(key, pending);
    return pending;
  }

  /** Records a topic seen in an update or created by the bot. */
  remember(chatId: string, name: string, threadId: number): void {
    this.store.rememberTopic(chatId, name, threadId);
  }

  /**
   * Sends into a topic, surviving somebody deleting it.
   *
   * The recovery was written twice — once for alerts and once for the live
   * slots — because resolving a destination and repairing a dead one are the
   * same knowledge, and only the first half lived here. A topic that has been
   * deleted is forgotten and re-created rather than losing what was being sent
   * to it; if re-resolving hands back the same dead thread, the message goes to
   * General, because a delivered alert in the wrong place beats none.
   *
   * `fixedThread` addresses one thread directly: a topic somebody created by
   * hand, or the one a live slot remembers posting into. Neither is the same
   * thing as the name's mapping, so a dead fixed thread is not a reason to
   * forget the name — only a dead thread the name itself points at is. That
   * distinction is what stops a third topic: a slot remembering a renamed
   * topic that was then deleted used to drop the mapping of the living topic
   * with the configured name, and re-resolving created another one.
   *
   * Says where the message landed, which after a recovery is not the thread
   * asked for. A live slot used to remember the one it asked for — the deleted
   * topic — and the next message it posted went there first.
   */
  async send(
    chat: TelegramChat,
    topic: string | null,
    text: string,
    fixedThread = 0,
    rich?: RichMessage,
  ): Promise<{ messageId: number; threadId?: number }> {
    const destination =
      fixedThread > 0 && chat.is_forum
        ? { chatId: String(chat.id), threadId: fixedThread, topic: topic ?? undefined }
        : await this.destination(chat, topic);

    try {
      return { messageId: await this.transport.sendMessage(destination, text, undefined, undefined, rich), threadId: destination.threadId };
    } catch (error) {
      if (outcomeOf(error) !== 'gone') throw error;
      const name = destination.topic ? topicName(destination.topic) : undefined;
      if (name && this.store.threadId(destination.chatId, name) === destination.threadId) {
        this.forget(destination.chatId, name);
      }
      const retry = await this.destination(chat, topic);
      const landed = retry.threadId === destination.threadId ? { chatId: destination.chatId } : retry;
      return { messageId: await this.transport.sendMessage(landed, text, undefined, undefined, rich), threadId: landed.threadId };
    }
  }

  /**
   * Drops a mapping whose topic Telegram no longer knows, so the next event
   * re-creates it instead of failing forever against a deleted thread.
   */
  forget(chatId: string, name: string | undefined): void {
    if (!name) return;
    // A topic that had to be re-created is evidence the chat is usable again.
    if (this.store.forgetTopic(chatId, name)) this.creationBlocked.delete(chatId);
  }

  list(chatId: string): Record<string, number> {
    return this.store.topics(chatId);
  }

  /** Re-allows topic creation after an administrator fixed the bot rights. */
  unblock(): void {
    this.creationBlocked.clear();
  }

  /**
   * Severity topics get the matching colour; per-job topics get a stable one
   * derived from the name, so a job keeps the same icon across re-creations.
   */
  private iconColor(name: string): number {
    for (const [severity, topic] of Object.entries(this.config.severityTopics)) {
      if (topic && topicName(topic) === name) {
        return SEVERITY_TOPIC_COLOR[severity as NotificationSeverity];
      }
    }
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
    return Object.values(SEVERITY_TOPIC_COLOR)[hash % 4];
  }
}
