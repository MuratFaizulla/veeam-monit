import { Injectable } from '@nestjs/common';
import { aboutServer, escapeHtml, renderEvent } from '../telegram/format';
import { aboutServerRich, renderRichEvent } from '../telegram/rich';
import { TelegramStateStore } from '../telegram/state.store';
import { Answer } from './answer';
import { CalendarReports } from './calendar-reports';
import { MachinesReports } from './machines-reports';
import { addressable, digestEvent, summarise } from './digest';
import { JobChoice, PointsChoice } from './job-choices';
import { JobReports } from './job-reports';
import { PointsReports } from './points-reports';
import { ReportChoices, RepositoryReports } from './repository-reports';
import { RestoresReports } from './restores-reports';
import { ServerEstate, ServerEstates, workingOn } from './server-estates';

/** The Selected server's jobs, for the job menu. */
export interface JobChoices {
  /** The server's name. */
  server: string;
  /** Undefined when they could not be read; `unavailable` says why, in HTML. */
  jobs?: JobChoice[];
  unavailable?: string;
}

/** The Selected server's jobs by 🛡's verdict, for the points menu. */
export interface PointsChoices {
  /** The server's name. */
  server: string;
  /** Undefined when they could not be read; `unavailable` says why, in HTML. */
  jobs?: PointsChoice[];
  unavailable?: string;
  /** Why they are not judged yet: the Evidence is pending. */
  pending?: string;
}

/**
 * What a command or a Button asks about the estate, answered.
 *
 * Which server a question is about is decided here, once: the server its
 * Button named, else the Selected server. A typed command names none, and
 * neither does a Button from before there was a list. With several servers
 * an answer says first which one it is about; every answer carries the
 * server's key for the Buttons under it.
 *
 * Apart from the cycle on purpose. These used to be members of the monitor,
 * each the same pass-through to a server's estate, so every new command added
 * one to the monitor's interface, to the class behind it and to the monitor
 * the tests stand in for it, and a test of one command built a whole monitor.
 * Nothing here watches anything or keeps anything: it reads which server is
 * selected, and asks that server's estate.
 *
 * Its methods are the questions and nothing else — what they share is
 * written beside the class — so the idle answers the tests use are held to
 * exactly these.
 */
@Injectable()
export class EstateAnswers {
  /** Whether an answer says which server it is about: only when there are several. */
  private readonly named: boolean;

  constructor(
    private readonly estates: ServerEstates,
    private readonly store: TelegramStateStore,
    private readonly reports: RepositoryReports,
    private readonly jobReports: JobReports,
    private readonly pointsReports: PointsReports,
    private readonly calendarReports: CalendarReports,
    private readonly machinesReports?: MachinesReports,
    private readonly restoresReports?: RestoresReports,
  ) {
    this.named = estates.all.length > 1;
  }

  /**
   * Where every job of the Selected server stands, as a message somebody can
   * be handed.
   *
   * The same counting as the daily digest, pulled instead of pushed. It is
   * rendered here rather than emitted as an event on purpose: an event goes
   * through the router to the topic its severity implies, and a clean summary
   * asked for in General would land in the recoveries topic, where nobody who
   * asked for it is looking. An answer belongs where the question was.
   */
  async summary(): Promise<Answer> {
    const estate = asked(this.estates, this.store);
    const read = await estate.jobs.jobsNow();
    if (!read.ok) return about(estate, { text: read.message }, this.named);
    const working = await workingOn(estate);
    const summary = summarise(read.jobs, working.byJob, working.unavailable);
    const clock = { now: new Date(), timezone: this.estates.timezone ?? '' };
    const event = digestEvent(summary, clock);
    return {
      // The very same event the daily message sends, rendered instead of
      // routed, and titled as the daily one is. Two renderings of one set of
      // figures began to differ within a day of existing; there is now
      // nothing that can differ.
      text: renderEvent(this.named ? aboutServer(event, estate.name) : event),
      rich: renderRichEvent(this.named ? aboutServer(event, estate.name) : event, clock),
      // The jobs that are not well are exactly the ones somebody reading this
      // is about to ask about, so the summary offers them rather than making
      // them be typed back in.
      jobs: addressable(summary),
      server: estate.key,
    };
  }

  /** A Job card on the Selected server for a half-remembered name, or the choices when several match. */
  async describeJob(query: string): Promise<Answer> {
    const estate = asked(this.estates, this.store);
    this.jobReports.expect(estate);
    return about(estate, await estate.jobs.describeJob(query), this.named);
  }

  /**
   * A Job card for a job a Button addressed by id, on the server the Button
   * named — or the Selected one, for a Button from before there was a list.
   */
  async describeJobById(id: string, server?: string): Promise<Answer> {
    const estate = asked(this.estates, this.store, server);
    this.jobReports.expect(estate);
    return about(estate, await estate.jobs.describeJobById(id), this.named);
  }

  /** Every job on the Selected server, worst first, for the job menu. */
  async jobChoices(): Promise<JobChoices> {
    const estate = asked(this.estates, this.store);
    const read = await estate.jobs.choices();
    return read.ok ? { server: estate.name, jobs: read.jobs } : { server: estate.name, unavailable: read.message };
  }

  /**
   * A job's restore points on the Selected server, named as for
   * `describeJob`: said at once to be coming, and the PDF `later` — or the
   * choices, when the name is none or several jobs share it.
   */
  async describePoints(query: string): Promise<Answer> {
    const estate = asked(this.estates, this.store);
    const found = await estate.jobs.pointsOf(query);
    return about(estate, 'job' in found ? this.pointsReports.asked(estate, found.job) : found.answer, this.named);
  }

  /** A job's restore points for a Button that addressed it, as for `describeJobById`. */
  async describePointsById(id: string, server?: string): Promise<Answer> {
    const estate = asked(this.estates, this.store, server);
    const found = await estate.jobs.jobById(id);
    return about(estate, 'job' in found ? this.pointsReports.asked(estate, found.job) : found.answer, this.named);
  }

  /** Every job on the Selected server by 🛡's verdict, the worst first, for the points menu. */
  async pointsChoices(): Promise<PointsChoices> {
    const estate = asked(this.estates, this.store);
    const read = await estate.jobs.pointsChoices();
    if (!read.ok) return { server: estate.name, unavailable: read.message };
    return { server: estate.name, jobs: read.jobs, ...(read.pending ? { pending: read.pending } : {}) };
  }

  /**
   * One job's report over a month, asked for by a Button that addressed the
   * job by id on the server it named — or the Selected one: said at once to
   * be coming, and the PDF `later`.
   */
  jobReport(id: string, server?: string): Answer {
    return this.jobReports.asked(asked(this.estates, this.store, server), id);
  }

  /**
   * The Repository report of every server, whichever is selected — a
   * repository is shared by several — asked for: every repository, or the
   * ones `query` names. What is said at once — that it is coming and how long
   * it takes, or, for a name that matches none, the names there are — and the
   * PDF `later`, when one follows. Read on demand and kept for half an hour.
   */
  repositoryReport(query: string): Answer {
    return this.reports.asked(query);
  }

  /** The repositories the report can be asked for, in its order, as the cycles last saw them, and how long it takes. */
  repositoryChoices(): ReportChoices {
    return this.reports.choices();
  }

  /**
   * One server's month of jobs as a calendar, asked for: the Selected server,
   * or the one `query` names — part of its name, in any case. Said at once to
   * be coming, and the PDF `later`; a name that matches no server is answered
   * at once with the names there are.
   */
  calendar(query: string): Answer {
    const estate = serverNamed(this.estates, this.store, query);
    return 'text' in estate ? estate : this.calendarReports.asked(estate);
  }

  /**
   * The machines a server backs up, asked for: the Selected server, the one
   * `query` names, or every server for «все».
   */
  machines(query: string): Answer {
    if (!this.machinesReports) return { text: 'Отчёт по ВМ недоступен.' };
    if (EVERY.has(query.trim().toLowerCase())) return this.machinesReports.asked(undefined);
    const estate = serverNamed(this.estates, this.store, query);
    return 'text' in estate ? estate : this.machinesReports.asked(estate);
  }

  /** The restores of the last month: of every server, or of the one `query` names. */
  restores(query: string): Answer {
    if (!this.restoresReports) return { text: 'Отчёт по восстановлениям недоступен.' };
    const name = query.trim().toLowerCase();
    if (!name || EVERY.has(name)) return this.restoresReports.asked(undefined);
    const estate = serverNamed(this.estates, this.store, query);
    return 'text' in estate ? estate : this.restoresReports.asked(estate);
  }
}

/** The server `query` names — by name or key, or a part of the name — or the Selected one for none; else what there is. */
const serverNamed = (estates: ServerEstates, store: TelegramStateStore, query: string): ServerEstate | Answer => {
  const asked = query.trim().toLowerCase();
  const estate = asked
    ? estates.all.find(({ name, key }) => name.toLowerCase() === asked || key.toLowerCase() === asked) ??
      estates.all.find(({ name }) => name.toLowerCase().includes(asked))
    : estates.selected(store.selectedServer());
  if (estate) return estate;
  return {
    text: [
      `🔍 <b>Сервера «${escapeHtml(query.trim())}» нет</b>`,
      '',
      `Есть: ${estates.all.map(({ name }) => escapeHtml(name)).join(', ')}.`,
    ].join('\n'),
  };
};

/** What asks for every server at once. */
const EVERY = new Set(['все', 'всё', 'all', 'все серверы', 'всех']);

/** The server a question is about: the one its Button named, else the Selected server. */
const asked = (estates: ServerEstates, store: TelegramStateStore, server?: string): ServerEstate =>
  estates.all.find(({ key }) => key === server) ?? estates.selected(store.selectedServer());

/** An answer about `estate`, carrying its key for the Buttons under it, and naming it when there are several. */
const about = (estate: ServerEstate, answer: Answer, named: boolean): Answer =>
  named
    ? {
        ...answer,
        text: `🖥 <b>${escapeHtml(estate.name)}</b>\n\n${answer.text}`,
        ...(answer.rich !== undefined ? { rich: aboutServerRich(answer.rich, estate.name) } : {}),
        // A report coming says its server in the message that shows it coming, which replaces the text.
        ...(answer.waiting ? { waiting: { ...answer.waiting, what: `${answer.waiting.what} · ${escapeHtml(estate.name)}` } } : {}),
        server: estate.key,
      }
    : { ...answer, server: estate.key };
