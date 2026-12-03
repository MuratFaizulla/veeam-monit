/**
 * Subset of the Telegram Bot API models this application consumes, plus the
 * internal notification contract that sits between the Veeam monitor and the
 * Telegram transport.
 */

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
  /** True for supergroups with topics enabled. Only forums accept a thread id. */
  is_forum?: boolean;
}

export interface TelegramForumTopicCreated {
  name: string;
  icon_color?: number;
  icon_custom_emoji_id?: string;
}

export interface TelegramMessage {
  message_id: number;
  text?: string;
  chat: TelegramChat;
  /** Present on messages posted inside a forum topic. */
  message_thread_id?: number;
  is_topic_message?: boolean;
  forum_topic_created?: TelegramForumTopicCreated;
  /** The Buttons under the message, as Telegram holds them now. */
  reply_markup?: TelegramKeyboard;
  /**
   * Set on a message only one person sees (Bot API 10.2); its `message_id` is
   * then 0, and it is edited by this id and its receiver instead.
   */
  ephemeral_message_id?: number;
}

/**
 * One button under a message. `callback_data` is capped at 64 bytes by
 * Telegram. A disabled one (Bot API 10.3) does nothing when pressed, and
 * carries no data: Telegram takes exactly one kind per button.
 */
export type TelegramButton = { text: string; callback_data: string } | { text: string; disabled: Record<string, never> };

/** Rows of buttons attached to a message. */
export interface TelegramKeyboard {
  inline_keyboard: TelegramButton[][];
}

/** One key of the keyboard under the input field. Pressing it sends its text. */
export interface TelegramKey {
  text: string;
}

/**
 * The keyboard that takes the place of the phone's own, under the input field.
 * It stays until another replaces it, whatever is posted in between.
 */
export interface TelegramReplyKeyboard {
  keyboard: TelegramKey[][];
  is_persistent?: boolean;
  resize_keyboard?: boolean;
  input_field_placeholder?: string;
  /**
   * Only for the sender of the message this one replies to. In a group, a key
   * pressed by one person must not change the keyboard of everybody else.
   */
  selective?: boolean;
}

/** What may hang under a message: buttons on it, or a keyboard under the input field. */
export type TelegramMarkup = TelegramKeyboard | TelegramReplyKeyboard;

/** Somebody pressed a button. The message it hangs under is in `message`. */
export interface TelegramCallbackQuery {
  id: string;
  data?: string;
  from?: { id: number; first_name?: string; username?: string };
  message?: TelegramMessage;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  /** The bot's own membership changed: added to a chat, or removed from it. */
  my_chat_member?: { chat: TelegramChat; new_chat_member?: { status?: string } };
}

/** One entry of the command menu Telegram shows next to the input field. */
export interface TelegramBotCommand {
  command: string;
  description: string;
}

/** A resolved delivery address: a chat and, for forums, a topic inside it. */
export interface TelegramDestination {
  chatId: string;
  /** Undefined means the General topic (or a non-forum chat). */
  threadId?: number;
  /** Topic name this destination was resolved from, for logging. */
  topic?: string;
}

/**
 * The lists are the definition and the types are derived from them, so that
 * anything needing to *check* a value — configuration parsing, the admin
 * endpoint that accepts one over HTTP — reads the same six words the type does.
 * They used to be written out three times, and the copies had already started
 * to be maintained separately.
 *
 * Order matters: it is the order an operator sees them listed in.
 */
export const NOTIFICATION_SEVERITIES = ['critical', 'warning', 'success', 'info'] as const;

export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

/**
 * Routing category. Job events carry the job name in `subject` and are the only
 * kind that can fan out to per-job topics; everything else is infrastructure
 * chatter that belongs in a fixed topic.
 */
export const NOTIFICATION_KINDS = [
  'job',
  'infrastructure',
  'repository',
  'security',
  'digest',
  'manual',
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationEvent {
  kind: NotificationKind;
  severity: NotificationSeverity;
  /** Job or repository name. Drives per-subject topic routing. */
  subject?: string;
  title: string;
  /** Label/value rows rendered under the title. Values are HTML-escaped. */
  fields?: Array<[string, string | number | null | undefined]>;
  /**
   * Lines under the title, already written as HTML, for an event laid out by
   * whoever raised it — a job alert. Shown in place of `fields`.
   */
  lines?: string[];
  /** Free-form trailing block, HTML-escaped. */
  body?: string;
  /**
   * What `lines` and `body` say, as a rich message's HTML (Bot API 10.1),
   * laid out by whoever raised the event: it goes under the event's figures
   * in place of them. Every event goes as a rich message where Telegram takes
   * one (`renderRichEvent`); this is for an event that has more to lay out
   * than lines.
   */
  richBody?: string;
  /** Facts placing the event, as HTML, on the rich message's line under its title after the verdict word: «VM backup · ran 42 min». */
  richMeta?: string[];
  /** The verdict in a sentence, as HTML, set off under the title of the rich message as the reports set theirs. */
  richVerdict?: string;
  /** Figures of the rich message's «Коротко», after `fields`: the label plain, the value HTML. Its picture draws them as tiles. */
  richFacts?: Array<readonly [string, string | number | undefined]>;
  /**
   * Identity of the condition being reported. Two events with the same key
   * inside `cooldownMs` produce one message, which is what keeps a permanently
   * broken Veeam login from posting every monitor tick.
   */
  dedupeKey?: string;
  cooldownMs?: number;
}

/** One entry of the optional TELEGRAM_ROUTES_FILE. First match wins. */
export interface TelegramRouteRule {
  /** All present conditions must match. */
  match?: {
    kind?: NotificationKind | NotificationKind[];
    severity?: NotificationSeverity | NotificationSeverity[];
    /** Case-insensitive regular expression tested against `subject`. */
    subject?: string;
  };
  /** Restrict this rule to one chat. Omit to apply it in every target chat. */
  chatId?: string;
  /** Topic name. `null` or "" sends to the General topic explicitly. */
  topic?: string | null;
  /** Stop processing without sending anything. */
  drop?: boolean;
}

export interface TelegramRoutesFile {
  routes?: TelegramRouteRule[];
}
