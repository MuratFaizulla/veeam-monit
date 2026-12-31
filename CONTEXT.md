# Domain language

Terms this codebase uses in a specific way. When a term is here, use it — in
code, in comments, and in the Russian text the bot sends.

## Evidence

What one reading of the Veeam estate established: every restore point the server
holds, every session that wrote one, and every job configuration saying whether
a job was supposed to run at all.

Two live slots — 🛡 Protection and 🧹 Orphaned backups — the **Points report**
/points sends and the **Job report** are questions about one Evidence. Reading it costs around
twenty requests and about forty seconds, so it happens on its own cadence
(`TELEGRAM_PROTECTION_INTERVAL_MIN`) and the answer is kept until the next one.
Only the selected server's Evidence is read. A server that is selected again is
read again at once, unless its Evidence is less than ten minutes old.

A point written by a failed run is discarded only when its own machine failed
in that run: Veeam marks the whole run failed when one machine of fifteen does.
The point set aside is that machine's failure, proven: the Points report draws
the day red by it. One nobody could say anything of is set aside too, and
proves nothing of the machine.
The **machine outcomes** come from the task sessions, or from the session log on a
Veeam whose REST API has none (1.1). Each failed session is asked once: a
finished session's outcomes never change. Replicas and other jobs whose points are
not in the restore point list are **proven by runs**: judged by the runs that
worked.

The **Session history** behind the Evidence is read whole on start and once a
day. In between, a scan reads only the sessions begun in the two days before
the previous read, which is one page instead of twenty, and merges them in by id.

Evidence is either **ready** or **pending**, and pending carries the reason a
slot can show. There is no third state and no sentinel: "never scanned" and
"Veeam did not answer this cycle" are both pending, with different reasons.

What a reading means is `readingOf` in `src/estate/evidence.ts`: pure, given
what the scan read, it says which failed sessions it must ask about their
machines, and then what the reading establishes. When to read, and what is kept
from one reading to the next — the Session history and the machine outcomes
(`src/estate/machine-outcomes.ts`) — is `src/estate/backup-evidence.service.ts`.
Readers take the Evidence as an argument; nothing reads it out of a field.

Refreshed once per cycle, as its own step, right after the job list is read
and before anything reads it — the alerts as much as the live slots. It used
to be refreshed by the live step, which runs last, so the alerts read the
previous cycle's evidence; after a cycle Veeam did not answer that was
pending, and the first alert after the outage lost the job's retry policy.

Readers outside any cycle take the current value from `evidence` instead: a
**Job card**, /points and the **Job report** asked for between cycles, and an
alert whose Evidence is still pending, which reads the job's own
configuration for its retry policy rather than going without "из 4" until a
scan succeeds. A pending Evidence is said by its reason, in the card and the
report alike.

## Run

One execution of a Veeam job, *including its automatic retries*. Not a session.

Veeam retries a failed job on its own and each attempt is a separate session, so
a job with the default three retries reports four failed sessions for one failed
Run. Everything the bot counts — failure streaks, missed backups, retained
history — counts Runs.

A Run **succeeded** if the attempt that finished it succeeded, whatever the
earlier attempts did. One that ended in a warning did not succeed — it
continues a failure streak — but the restore points it wrote still count:
Veeam finished the backup, with complaints. Only a session that *failed* has
its points set aside (see **Restore point**). Two questions, two answers.

Which sessions are one Run is decided in one place, `src/estate/runs.ts`,
and read by everything that needs it: the alert's **Attempt** label, the
failure streak in 🛡 Protection, the run list on a **Job card**, and both
reports. They used to fold sessions by rules of their own, and the streak's
— start to start — counted a Run whose attempts took longer than the
allowance as several: one night the alert called "3 из 4" was, to 🛡, three
failed Runs in a row.

A job only a hand starts has no retries: Veeam retries only the runs it
starts itself, so each of its sessions is a Run of its own (`retryWindowOf`).
That rule was the Job report's session pages' alone, and its first page
folded a failure and the start after it into one Run a retry had saved.

A session is an attempt, not a Run; in code it is `JobSession`.

## Restore point

One recoverable state of one machine. Veeam creates one per protected machine
per Run, so a job covering eight VMs produces eight restore points offering the
same single moment to restore to.

A restore point **counts** only if the Run that wrote it succeeded. A failed Run
leaves one behind anyway, and the point it leaves is a file on a repository, not
a state anybody should plan to restore to.

Which Run wrote a point is decided by *when the point appeared*, not by the
session id the point carries: Veeam stamps a point with the session that opened
the Run, and a retried Run keeps writing into the same point.

A job's points are told **per machine**: "3 точки" is three moments each of its
machines can be restored to, which is the number to hold against retention.
Veeam's own count — one per machine per Run — is given once, as the total. It
used to be each job's count, and OPS_Billing_Prod read "69 точек" for three
nights of twenty-three machines.

## Chain

A Full and the increments written after it, each depending on the ones before.
A Run is a Full when most of its points are `Full`; a machine added to a job
gets a full first point on an incremental night, and that night begins no
chain. The chain being written is "the newest Full and the Runs since".

The chain before it stays on disk until retention lets the whole of it go, so a
job kept for seven days can hold eleven points. A job whose every Run is a Full
has no increments at all, and reads its machines whole each time: OPS_Exchange
ran on Fridays with its Active Full on Fridays.

Worked out from the point types in the Evidence (`chainOf`); a server that does
not type its points has no chain, and nothing is claimed about one.

## Point size

What a Run's points take up, from the job's **backup files**: a point carries
no size, but each file names the points it holds (a `.vbk` for a Full, a `.vib`
for an increment), and that is how a file is put in the Run that wrote it — by
date it would land in the wrong one, a Run beginning at 23:32 whose first point
appears the next afternoon. The **Points report** says what each chain's files
hold and take up, a typical increment (the median: the night after a Full can
be ten times the others), and what the job takes up altogether. A Full whose
file is there and empty is "still being written". Read when somebody asks, a request per
backup; the scan never reads files. The **Job report**'s chain, and the Full
it holds the next one against, put a file in its Run the same way
(`runSizesOf`).

## Missed Full

A day the job's settings owe a Full — Active or Synthetic, on chosen weekdays or
once a month; Veeam has no "every other week" — that passed after the newest
Full with no Full taken. Veeam takes the Full on that day whether or not the day
is in the job's own schedule (OPS_3CX runs on Wednesdays and took its Full every
Saturday), so a day without one is a Full that did not happen, not a schedule
that never asked for it. A day counts twelve hours after it ends, so a Full that
starts at 23:40 is late rather than missed.

Owned by `src/estate/full-schedule.ts`; a monthly day is read as a
**Scheduled start**'s is. A missed Full is one of the things the **Verdict**
can say of a job; see **Standing**.

## Standing

What one job is owed and what it has: whether it is **excused** from producing
restore points at all, and if not, its recent Runs, its Cadence, its failure
streak and its retained history.

A job is excused only on positive evidence — switched off in Veeam, or
configured to start by hand. A job whose configuration could not be read is
judged: an unknown schedule is treated as a real one, because the failure mode
of the other choice is silently dropping a job from every check.

Standings are worked out from one Evidence by one rule — by 🛡 Protection
once a cycle, and by /points and the **Job report** when somebody asks
(`judgementOf`) — so they cannot disagree about which jobs are in scope or
how many were left out. /points used to work out its own excuse, a copy of
the rule, twice.

The **Verdict** is whether a job needs somebody, judged against the clock
when it is asked: no point at all; none for longer than its deadline — the
job's own interval times `TELEGRAM_PROTECTION_OVERDUE_FACTOR`, never less
than `TELEGRAM_PROTECTION_STALE_DAYS`; failing run after run; or past a
scheduled Full. Anything else is fine. How many Runs it has skipped is said
beside, not decided by: one late night wakes nobody. 🛡 lists every job by it,
and the Points report and the Job report open with it in the same words —
without a name, /points offers the jobs 🛡 lists, in 🛡's order, and the
points menu lists every job by it, the worst first.

It used to be two topics: 🗂 Restore points listed a job by the Runs it had
skipped and 🛡 by its deadline, and the two said it of the same job in
different words. On 7 October 2026 🗂 became part of 🛡, and for the rest of
that day /points still judged by 🗂's rule: a nightly job two days without a
point was fine in 🛡 and "behind" in /points. The Verdict has lived with the
Standing since, where both read it.

Owned by `src/estate/job-standing.ts`; the facts of a job's points, and the
words they are said in, by `src/estate/point-facts.ts`.

## Cadence

How often a job actually runs, in days: the median gap between its recent Runs.
Median rather than mean, so one long outage does not redefine a nightly job as a
monthly one. Null when there is too little history to tell, and then nothing is
claimed about missed Runs.

Inferred, never read from the schedule. Computed once, in the Evidence, because
two modules deriving it from the same timestamps is two chances to disagree.

## Scheduled start

A moment a job's schedule has Veeam start it by itself, as opposed to how
often it actually runs (**Cadence**): daily on its days at its time; monthly on
its day of the month — a date, or the first to the last of a weekday — in its
months; or periodically, every so many hours or minutes counted from
midnight, past the hour as set, in the hours its window permits. A job
started by hand, after another job or continuously has none: nothing in its
schedule says when. The times are the Veeam server's clock, taken to be in
`TELEGRAM_TIMEZONE`. A monthly day is the week Veeam names, not the date it
fills in beside it.

The schedule is read once (`timetableOf`): the **Job report** counts its
missed starts against the starts it owes, the **Job card** and both reports
say it in its words, 📅 names its kind, and the **Repository report** draws a
week of it. A **Missed Full**'s day of the month is read by the same rule.
It used to be read four times; the Job report's copy knew daily schedules
only, so a monthly or a periodic job never missed a start, and the words said
a job on the fourth Saturday ran on the 1st, the date beside it. 📅 lists
today's starts by Veeam's own next run, not by the reading.

Owned by `src/estate/schedule-planner.ts`.

## Repository capacity

How full one repository is, worked out once from what Veeam reports.

What is occupied is **capacity − free**, not `usedSpaceGB`: on some VBR/storage
combinations that field counts logical or deduplicated data and can exceed
capacity outright. `usedSpaceGB` is the fallback, used only when free space was
not reported.

The two percentages are not interchangeable. **usedPercent** draws the bar and
may rest on the fallback, so it is an illustration. **freePercent** raises the
low-space alarm and exists only when Veeam actually reported free space — a
guess is not grounds for waking somebody up, and an unknown percentage is never
zero.

Owned by `src/estate/repository-capacity.ts`. The 💾 slot renders what
it is given, like every other live slot.

## Configuration backup

Veeam's backup of its own configuration — what a lost backup server is
rebuilt from, with its jobs, repositories and passwords — as its newest runs
show it: the latest one that ended, the latest **good** one, and what is wrong.
A good run is a success or a warning. Why a run failed or warned is written in
its log alone — the session's message is empty, or says "Warning" — so the log
of the latest run is read when it did not succeed, and its lines that failed or
warned are the **reasons**.

Three things are wrong with it, said as one alarm a day while any lasts:
**never** (Veeam keeps no run of it at all), **failed** (its latest run
failed — said at once), **stale** (the latest good one is older than
`TELEGRAM_CONFIG_BACKUP_DAYS`). A fourth, **unencrypted**, is a warning whose
log says encryption is disabled: the backup was made without the passwords and
certificates. It is a setting somebody has to change, said once a week under a
cooldown of its own, so a failure after it is not held back for the week. A
newer Veeam refuses such a backup outright, and that is **failed**. Fine again,
both alarms are forgotten, so the next problem is news at once.

Read from the sessions by type, every half hour on every server: the backup's
settings, `/configBackup`, are open to the Backup Administrator role only, and
the monitor's account is a viewer. Sessions that come back with not one
configuration backup among them were not filtered by type, and say nothing
either way.

The reading is `src/estate/config-backup.ts`; the alarm
`src/monitor/config-backup-alarm.ts`; 🩺 says when the latest good one was made.

## Restore

What somebody brought back out of a backup or a replica, by hand: a whole
machine, an Instant Recovery, files out of a point, a failover. A session of its
own, whose type says the kind (`RESTORE_KINDS` in `src/estate/restores.ts`);
no job owns it, so neither the job list nor a job's sessions show it, and no
job alert ever said one failed.

Every cycle, on every server, the sessions begun in the last day — or since the
oldest restore still going, an Instant Recovery runs for days — are read, and a
restore is said twice: when it starts, and when it ends. Its log says where it
came from and where it went (repository, host, datastore, the name it was given),
how much and how fast, and why it failed. A failed one is critical; one
somebody canceled is not.

What was said is kept in memory, not in the state file. The first reading after
a start says nothing, so a restart does not announce a day of restores again; a
restore that began and ended while the bot was down is not said.

The reading is `src/estate/restores.ts`; the alerts `src/monitor/restore-watch.ts`,
under the kind `restore`, whose topic is `TELEGRAM_TOPIC_RESTORES` (in `single` mode
a failed one goes to the alerts). One going on is also in ▶️, beside the jobs.

The **Restore report** (`/restores`, `src/estate/restores-report.ts`) is a month of
them as a PDF. A failed restore counts against it only while the same machine was
not restored on that server later.

## Repository report

Every repository of every server, as one PDF `/repos` sends: how full it is,
what writes to it and when, how many jobs write at once hour by hour, what is
wrong and what to do, and where a new job fits.

A repository here is the **folder**, not Veeam's object. One share attached to
four servers is four repositories to Veeam and one disk to everybody else, so
the attachments are grouped by the folder they point at, whatever address
reaches it — and two attachments of one folder on one server, or one named
after a share it does not point at, are said as settings that do not add up.
A chain whose job is on another server is not an orphan; one no job on any
server owns is, and its size is told in disk terms: an array that
deduplicates holds more file bytes than it has disk.

Errors are counted by **Runs**, the same rule as everywhere else; the hour by
hour load counts attempts, because every attempt writes. A job **hangs** when
it has been running more than six hours and three times its usual length.
Moving a start is proposed only where the job's whole usual run stays inside
the backup window, 18:00–07:00.

A job **writes to** a repository when its backups go there or, a replica,
its metadata does: the one repository a replica names, and only in its own
settings, never in the job list. Both reports find who writes where by that
one rule (`src/estate/repository-writers.ts`); the **Job report** used to
take the job list's word for it, and a replica that wrote beside a job's
newest Run was nobody.

Read on demand only — a few hundred requests across every server, whichever
is selected — one reading at a time, kept for half an hour. What it will be
about is said before it is read: the cycle reads every repository each minute
for its free space, which is enough to list them in the menu and to refuse a
name that matches none, so only the report itself waits. What is said
meanwhile, and how long it takes, is the report's to say, the Job report's
too, and so is what the report menu says of how long it takes; the commands
pass it on, and used to write all three. A server that stops answering keeps
what it said before it stopped.

Printed, one at a time, by a headless Chromium (`REPORT_BROWSER`) from one
HTML document laid out to the page, in the **report envelope** both reports'
pages go in: the font inside it, and a rule that the browser fetches
nothing, whatever a page names — which is what lets it run with no sandbox.
The moment a report was read, the caption under its file and the file's name
are the envelope's too (`src/estate/report-envelope.ts`). It used to be the
Repository report's page: the Job report borrowed its font and its stamp,
and every page kept the no-fetching rule by itself.

What it says is `src/estate/repository-report.ts`, pure; reading and
answering, `src/estate/repository-reports.ts`; the page,
`src/estate/repository-report-page.ts`; printing, `src/estate/report-printer.ts`.

## VM report

Every machine a server backs up, as one PDF `/vms` sends and an Excel of the
same rows: each machine's job, its newest restore point, how it stands, and
at the end the **old chains** on the repositories.

A machine is one the job's newest **Run** took, or one the job names by
itself; one in a container a job names (an Org VDC, a vApp, a folder) is
known by the run alone. It stands first by its own result in that run, then
by its newest point: older than that run, or than the newest **Scheduled
start** at least twelve hours old, is late.

An **old chain** is a backup no enabled job on any server writes. Servers
sharing a folder each list its chains, the ones of other servers as
imported; two listings are one chain when they are in one folder, under one
name, with the same newest point, and a chain is live when any listing of it
is a live job's. One that grew in the last two weeks is somebody's, under
whatever name; a switched-off job's chain that grew after its last run is
carried on by another server. Neither is old. What is old is said, never
deleted, and never called safe to delete.

While it is made, the message that said it was coming shows its steps
(**Waiting**) and ends saying it is done. What a report learns is kept for
the next: another server's reading for ten minutes, an old chain's size for
a day, and a server's **Habits** — a job list or a job's settings that never
answered, not waited for again for six hours. The server a report is about
is always read afresh.

## Job report

One job over a month, asked for by the Button under its Job card, as a PDF:
first a page that says how the job stands, judged by its Runs — a verdict,
its numbers, the month of Runs, what to do, its machines and who else wrote
to the repository during the newest Run — and then the job's sessions as
Veeam's own session report prints them, a **Session report**. Both halves
fold the month's sessions into Runs by one fold, so they agree which session
is a retry.

Its points are not its own: how far back the job goes, its newest point, the
chain and its Fulls, and the **Verdict** 🛡 lists it by are the server's
**Evidence**'s, as /points has them, and the verdict opens the page and the
caption in 🛡's words. While the Evidence is pending the page says why, as
the Job card does, and claims nothing of the points. It used to read every
restore point of the server again and judge them by rules of its own: a
failed Run's point of a machine that failed in it counted, a day with a
.vbk file was a Full — which a machine added to the job writes on an
incremental night — and a verdict of its own said «норма» of a job 🛡 listed.

A Session report is a block a session, newest first, not a Run: Veeam's
retries are blocks of their own, marked «(Retry N)» by the attempt they were
of their Run, and «(Full)» when most machines took one; a job started by hand
has no retries, since Veeam retries only what it starts. Each says Veeam's
numbers in Veeam's English and, for every machine, what its log said that
was not a success. A session's backup size is that of the files written
during it; before the oldest file kept, it is unknown rather than nothing.

A machine is judged by Runs too: one whose first attempt failed and whose
Run's retry saved it is saved, and said to be saved by the retry; one no Run
saved in the month is **never saved**, whatever its attempts said; one the job
names that no Run took on is **absent** — deleted, renamed or made again in
vCenter. A Run still going counts for neither side. A machine is saved when a
Run saved it, a replica's as much as a backup's: the Evidence keeps no
machine's points apart, and a replica's are on the target host, which the
bot does not read. A **Scheduled start** no Run came for — from two hours
before it to twelve after, and never past halfway to the next one, so a job
started every six hours that skipped noon has not made it up at six — is a
missed start, counted on the days after the job's first Run of the month and
before today. One that falls while a Run is still going is not owed at all:
Veeam does not start a job that is running, and a six-hourly job whose Runs
take eight hours skips every other start by design.

A machine is judged only by the Runs whose machines were read. On a server
whose REST API is 1.1, which has no task sessions, a session's machines are
what its log says of each — how it ended and why, without times or sizes —
as the alerts read them. A session whose machines Veeam would not give
leaves a machine none of the Runs read took on **unknown**: said so, and
neither never saved nor absent; the page says what could not be read, and
why in a few Russian words (`readFailureOf`), never in Veeam's, which for a
connection that failed name the server's address. Both
used to be an empty place the report could not tell from none, and every
machine of the job was printed in red as never saved.

Read from the job's own server when asked — a few dozen requests, no restore
point among them — and kept by nobody; printed by the same browser, one
report at a time, in the same envelope. The job's month — its attempts and
their machines, the logs that say why, its configuration, and what could not
be read — is asked of the **Job reads**. Who else wrote to the repository
is every job that **writes to** it, a replica among them, by the rule the
Repository report reads.

What it says is `src/estate/job-report.ts` and, for the sessions,
`src/estate/session-report.ts`, pure; reading and answering,
`src/estate/job-reports.ts`; the page, `src/estate/job-report-page.ts`.

## Points report

One job's restore points, as a PDF: what /points sends, and a key of the
points menu, the 🗂 Button under a **Job card** and 🔄 under the report
itself. A page in the look its user drew for it: the job and how it stands
— the **Verdict** 🛡 lists it by, in 🛡's words — five numbers: the newest
point, how far back each machine reaches, the **Chain** being written, the
next Full, the disk; then the last five weeks, a machine to a row and a day to
a cell; and under them the machines' errors, what to do and the chains on
disk. A job in trouble trades the chain and the next Full for its last Full
and how many of its machines fail. The caption says the verdict, the newest
point and the depth, and the next Full, so that nobody must open the file to
know; the Buttons under it ask again or open the card.

A machine's day is a Full, an increment, a day its own run failed it, a day
before the oldest point retention kept, or nothing — which today is until its
run writes. It is red only on positive evidence: a point the scan set aside
because its machine failed (the **machine outcomes**), or what Veeam said of
the machine in one of the job's newest failed attempts, which the **Job
reads** read when asked. A failed Run is not a failed machine. What to do
follows from a fact or is not said: a machine failing now, by what Veeam
said; one the job ran past without a point or a word; why the job writes
nothing, when no machine says; a **Missed Full**; for information, a machine a
run saved again, and retention holding more than it keeps because a chain
goes only whole. «Ничего делать не нужно» is said too.

Its points are the **Evidence**'s, as 🛡 and the Job report have them — the
same verdict, the same depth, the same chain — and asking reads only what the
scan does not: the job's backup files (**Point size**), its configuration —
the repository, the machines it names — and the machines of its newest failed
attempts. While the Evidence is pending, or for a job **proven by runs**,
there is nothing to draw: the answer says why at once, as the Job card does,
and no file follows. Printed by the same browser, one report at a time, in
the **report envelope**; a job of many machines goes on over further pages,
the days' header on each.

It used to be a message: a calendar a week to a row in monospaced text, the
job's runs in it, which could say a job had a point that day and not that one
machine of fifteen did not.

What it says is `src/estate/points-report.ts` and, for the days,
`src/estate/points-calendar.ts`, pure; reading and answering,
`src/estate/points-reports.ts`; the page, `src/estate/points-report-page.ts`.

## Live slot

A topic holding exactly one message, edited in place rather than appended to.
State, not events. 🛡 Protection is the exception that may hold several,
numbered, when the list does not fit in Telegram's limit. It lists only the
jobs that need somebody, two lines each — what is wrong, and under it the
facts to check it by — and counts the rest, so that is a bad day rather than
every day; listing all ninety took four messages. The chain, retention and
totals are in the **Points report**, per job. A slot a cycle does not publish is **taken
down**: its messages are deleted from every chat, once — a slot that no longer
exists (**retired**, `RETIRED_SLOTS`), one switched off by its setting, or
every slot while `TELEGRAM_LIVE` is off. The live module is handed a whole
cycle's pages and decides it; the monitor used to delete the retired slots
itself, and nothing deleted a slot switched off: 🧹, turned off, kept its last
message until it was too old for the bot to delete. A page posted anew
takes the pages after it along: each used to be replaced on its own clock, and
the continuation sat above the page it continued.

Declared once in `src/live/slots.ts`, with whether it addresses a thread
somebody created by hand. The slot names come from that declaration, including
the type and the config record.

Every slot gets the **heartbeat**: an unchanged message is still rewritten every
few minutes, so a frozen "Обновлено" means the monitor stopped, and a message
somebody deleted is noticed. Nothing is pinned. A slot posts a fresh message
every 36 hours, and each pin left a "pinned …" notice in the topic that
outlived its message and could not be removed by the bot.

Every slot ends on one footer line, "Обновлено …", written by `footerOf` and
recognised by `isFooter` in `src/live/format.ts`. The live module leaves that
line out when deciding whether a slot changed, so a renderer that spelled the
footer itself would rewrite its message every cycle. Fitting a slot under
Telegram's limit is `fitted` or `paged`, never a loop of the renderer's own.

What every slot says after a cycle is decided in one place,
`src/live/snapshots.service.ts`: a cycle's jobs, Working sessions,
repositories, whether the account signed in and the monitor's own health go
in, one page per slot comes out, in publishing order.
The monitor adds the health — the one input only it has — and sends the pages.
It used to build each slot's input itself, in private methods no test could
reach without running a whole cycle.

A slot outlives its message. Telegram stops letting a bot edit or delete its own
message about two days after it was *sent*, however recently it was last
written, so the message is retired and replaced after 36 hours — while deleting
it is still allowed. Left later, the slot meets an edit that fails and a
deletion that fails with it, and is left with one message frozen at its last
good content and a second posted beside it, which is what the ▶️ topic did. A
ref whose `createdAt` is unknown is retired at once: betting on it being young
is the same bet that produced the frozen message. When a message is due, and
deleting the one it replaces, are the **Posted message**'s.

## Delivery

Turning one notification event into one message per chat it belongs in, and
saying what became of it. Routing, the severity filter, the cooldown, the retry
in General and the eviction of a chat that removed the bot are all inside it.
An event about a **Server** is checked against the cooldowns its **Server
sending** hands in — that server's, by the monitor's clock; any other against
the state file's under its key as written, by the wall clock.

A **DeliveryReport** names the outcome rather than reducing it to "sent or not":
`cooldown`, `severity-filtered` and `dropped-by-rule` are three different
reasons an alert never arrived, and an operator asking "why did nothing come"
needs to be able to tell them apart without reading the log.

A chat that removed the bot is let go the same way by whoever hears it first —
Delivery, the live module or **General** — rather than written to until an
alert happens to go there.

Owned by `src/telegram/telegram.service.ts`.

## Call outcome

How one call to Telegram ended, said once, by the transport: **done**;
**gone** — the message or topic it addressed no longer exists; **refused** —
Telegram's own answer that asking again changes nothing (too old, no right);
**later** — no answer that counts: a dropped connection, a 5xx, a 429, or a
page that is not Telegram's answer at all; and **chat gone** — the bot was
removed from the chat. Every caller acts on the outcome; none reads Telegram's
codes or wording.

They used to read them each for itself, and disagreed. A proxy's error page
carries no code, was read as 0, and the live module took 0 for a refusal: a
message it should have deleted on a later pass was written off, and ▶️ showed
two again. Topic creation took any failure for missing rights, and one 429
sent every new job's alerts to General until a restart; it is shut now only
by a refusal. A 429 holds every call to that chat, whatever its method, for
as long as Telegram asked — only the queued messages used to wait.

Owned by `src/telegram/transport.service.ts`.

## Posted message

A message the bot posted, and what Telegram's clock makes of it: a bot may
edit and delete its own message for about two days after it was *sent*,
however recently it was written to, and then never again. A message kept
current — a **Live slot**'s — is **due** for a fresh one 36 hours after it was
sent, and at once when nobody knows when that was. One the bot no longer wants
— a slot's replaced message, the **Menu** of an older layout, what /clear
takes back, people's messages among them — is deleted until it is gone or
**refused**. One Telegram was not answering for (**later**) is **left**: kept
in the state file, across restarts, and deleted on a later pass — each cycle
of the live module, each look at the menu, and the next /clear, which a
private chat has nothing else to come back with. One still there 48 hours after
it was sent is **written off**, not asked about again but said in the log, for
a person to remove.

It used to be three protocols with three answers. The live module kept what it
could not delete; General asked once to delete the menu it replaced and ignored
the answer, so one dropped connection left the old menu for good; /clear forgot
every message it tried, deleted or not, and told a 429 as "no right, or older
than two days". 48 hours was spelled in two places.

How the slots' messages and the ones left are keyed in the state file is
`LiveMessages`' alone (`src/telegram/live-messages.ts`).

Owned by `src/telegram/posted-messages.ts`.

## Update

One thing Telegram tells the bot: a message, a command, or a change to the bot's
own membership. How it arrives — a webhook callback or long polling — is chosen
by whether `TELEGRAM_WEBHOOK_URL` is set, and nothing downstream knows which.

Hearing and sending are separate modules. They share the transport and the chat
registry and nothing else, and no caller of one ever wants the other.

Hearing an Update and interpreting it are separate too. **Intake** first
decides whether the chat may be spoken to at all (**Access**), then registers
the chat and any topic a message mentions, publishes the command menu and sets
up the webhook or the polling loop at startup. Both transports end in its
`handleUpdate`: the webhook endpoint in the controller and the polling loop are
two adapters of that one seam. What the Update *means* — a command or a
**Button** in General, answered — is decided after it, by a module with no
lifecycle, so a test of a command never constructs the polling loop. One that
did once hung the whole test run.

What a command needs from the monitor — its health, the servers, selecting
one, a pass on demand: the cycle — it asks through `Monitor` in
`src/monitor/monitor.ts`, not through the monitor class. The HTTP surface does
the same. What it asks about the estate — the **Summary**, a **Job card**, the
job and points menus, a job's points, the reports — it asks the **Estate answers**, which have
no cycle behind them. Each seam has two adapters: the real one, and the idle
one the tests use for a world with no Veeam, which a test keeps in step with
it.

**Access** is who the bot talks to, because anybody can find it by name: a
chat in `TELEGRAM_CHAT_IDS` is a *recipient* — the only kind anything is ever
sent to; a private chat with somebody in one of those is a *member*, answered
but never sent alerts; with nothing configured it is *setup*, told only its own
id; anybody else is *none* — a private chat is not answered, and a group is
left. Membership is asked of Telegram and remembered for ten minutes. The chat
registry holds recipients only: it used to take any chat an update came from,
so a stranger who pressed Start was sent every alert from then on. Owned by
`src/updates/chat-access.ts`; the registry's half by the state store.

Intake is owned by `src/updates/updates.service.ts`; commands and Buttons by
`src/updates/commands.service.ts`, declared in `src/updates/commands.ts`.
**General** — what was said there, the **Menu** kept under its input field,
and `/clear` taking it back — is `src/updates/general.ts`, which both use.
It used to be lodged in the commands module: a timer keeping the menu, in a
module that said nothing in it had a lifecycle, and a deletion protocol of
its own beside the live module's copy. Deleting a message — until it is gone,
gone already counting as gone, or refused, and on a later pass when Telegram
was not answering — is the **Posted message**'s, for General and the live
module both.

## Attempt

Veeam retries a failed job by starting another session, so one bad night is
three or four sessions. Two of them are the same **Run** when the newer started
inside the retry window of the older finishing — the job's own `awaitMinutes`
plus an allowance for how long the failing attempt took.

The alert says which attempt it is, as Veeam's console names the session —
"(retry 1)", and "(Full)" when the run was one — because three messages a
night with identical text were three attempts at one run and nothing said so;
and what comes next, which is what decides between waiting and going to look:
"Veeam will retry ≈ today at 04:33" while the job has attempts left and the
wait since the last one has not run out, "No more retries" once either has,
and "Retry 1 is running now" when the next attempt is running as the failure
is read. Alerts are written in English; the live topics in Russian. That answer is `standingOf`, by the same rule that folds the
attempts; an attempt with no end yet is the next attempt of the failed run
it follows, never the end of it. Veeam retries only the runs it starts
itself, so a job set to start by hand, or switched off in Veeam, has no
attempts to promise whatever its retry settings say (`retriesAllowed`), and
none of its sessions is the retry of another (`retryWindowOf`). A
scheduled job somebody started by hand cannot be told apart: the REST API does
not say who started a session.

A failure is announced when the result changes, which is after the first
attempt, so that alert alone always said "попытка 1 из 4", as it used to read. A run announced while
Veeam still had attempts left is a **Retrying run**: it is followed until the
job's result changes — a retry that worked is a recovery, and says which
attempt did it — or Veeam stops trying, which is one more alert, "(retry 3) —
failed, no more retries". The attempts in between say nothing. Following
costs no request until the job's last run moves, which is when Veeam starts
another attempt. Kept in the state file, so a restart between two attempts
does not lose the last word; remembered by the **Job memory**, followed by
the **Job alert** module.

Every failure alert lists the machines that went wrong, each with Veeam's
reason, instead of the session's message — which for a failed machine is
"Processing APPDB1-T3Q4", its name and not a word about why. The reason comes
from the task sessions, or on REST API 1.1 from the session log (`machineResults`).
The job card reads the same.

What Veeam's words mean is one module, `src/veeam/session-text.ts`: which
machine a line blames and why (`machineLine`), with "Processing <machine>
Error:", the line that repeats the connection parameters — the service
account among them — and the agent's call stack taken off. A session's own
message goes through it once, when the job's sessions are read: what travels
on is the text worth showing (`sessionText`) and the machine it blames
(`blameOf`), never the message as Veeam wrote it. Shown raw, a Job card's run
list once carried "Logon attempt with parameters […] Login: […]" into the
chat. A machine the session blames takes the session's reason over its own
task's, which may say no more than the step it stopped at.

Whatever else shows Veeam's words has them from there too: the **Job report**
says what went wrong by the first line worth reading (`saidOf`), and its
Session report prints a session's message and a machine's log a line each
(`linesOf`). The connection parameters are cut from every line, wherever in
it Veeam put them. Both reports used to cut Veeam's words by rules of their
own, without that one, and the PDF in the chat could carry the service
account.

Distinct from the remembered result, which is what stops the repeats: a job
reports `none` while a retry runs, and recording that over `failed` made the
next failure look like a new one. `none` is not a result — see
`rememberedResult`. The same mistake lost every recovery, whose definition is
"the previous result was bad".

Owned by `src/estate/runs.ts`, with the **Run** it is an attempt at.

## Transition

A job's result changing from what the monitor remembers, and the alert that
change is worth: into `failed` is critical, into `warning` is a warning, and
into `success` is worth a message only as a recovery from something bad. A
running retry reports `none`, which is not a result and changes nothing.

Deciding is separate from sending. `src/monitor/transitions.ts` says what is
owed and what to remember; the **Job alert** module sends it and records the
result only once the alert was delivered — a delivery that reached nobody has
not dealt with anything, so the transition stays pending and is tried again
next cycle.

Repositories are said by `src/monitor/repository-alarms.ts`, through the
server's **Server sending**: below the threshold warns, below half of it is
critical, back above it re-arms — the next shortage is said at once rather
than after the cooldown of the last. The hour the daily **Summary** goes out
is `digestDue`, in `TELEGRAM_TIMEZONE`, by the monitor's clock.

## Job alert

Everything the bot says about a server's jobs in 🚨 Alerts and 🟢 Recovered, and
when: a failure, a warning, a recovery, and the last word on a **Retrying
run**. One module per **Server**, built by the monitor beside it and called
once a cycle with the job list and the **Evidence**; the alerts come out sent,
and what is remembered is advanced only for those that were delivered.

Behind that one call: which change is worth a message (**Transition**), which
failed run Veeam is still retrying and how it ended, where the job's retry
policy comes from — the Evidence when a scan has finished, the job's own
configuration otherwise — the **Attempt** line, and the machines that went
wrong. They used to be private methods of the monitor and the modules around
them, reachable only through whole monitor cycles; a script that wanted to show
what an alert looks like copied the field list by hand, and the copy drifted
within the day. Sending is handed in — the server's **Server sending**, which
names the server and keeps its cooldowns — and so is the clock, the monitor's.

Not in it: the server not answering and the account not signing in, which are
the **Server watch**'s; repository space and the daily **Summary**, which are
the monitor's own.

Owned by `src/monitor/job-alerts.ts`.

## Server watch

Whether one **Server** answers and whether the monitor account signs in there,
and what the bot says when either changes: "Veeam is unreachable", "Veeam is
reachable again", "the monitor account cannot sign in", "signs in again", and
"Job monitoring is off" while no account is configured. One per server, built
by the monitor beside it like the **Job alert**, and asked first in every pass;
sending is handed in — the server's **Server sending**, which a sign-in that
works again asks to forget the failure's cooldown, so the next failure is news
at once.

What was last said is kept in the state file, so a change is said once
whatever restarts in between, and said again next pass if it reached nobody.
A server that does not answer the first time it is seen is reported; one that
answers is not — "starting up is not an event" was written against six
"монитор запущен" in one afternoon of restarts, not against a server that never
answered. It used to be kept by the monitor in memory: an outage the bot was
started into was never announced, though its recovery was, and a sign-in that
came back after a restart came back without a word.

Its health is the latest pass's. The error it carries is what went wrong in
that pass — in it, or in any step the monitor ran after — and a clean pass
clears it. /status used to show "Последняя ошибка" from whatever failed last,
a week ago as readily as now, until the bot restarted.

Owned by `src/monitor/server-watch.ts`; what it remembers by
`src/telegram/server-memory.ts`.

## Server sending

How what the monitor says about one **Server** goes out, and that server's
cooldowns. With several servers an event names its server first in the title
— what a notification on a locked phone shows — and its cooldown is that
server's alone: the same job id on two servers is two conditions, not one.
With one server an event goes as it is, under the key it always had, so a
state file from before the server list still holds the cooldowns it was
written with. The file is as it was: with several servers, a server's
cooldowns lie under its key and a colon.

One per server, built by the monitor beside it and handed to its **Job
alert**, its **Server watch** and its repository alarms. What lets a cooldown
go early — a sign-in that works again, a repository back above the threshold
— forgets it through the server's sending, under the key it was sent with.
Only the monitor used to know how to make a key one server's, so the Server
watch was handed a way to forget one, and the repository alarms handed their
keys back for the monitor to make them the server's.

**Delivery** checks an event against the cooldowns the sending hands it, and
arms them, by the monitor's clock — the one the hour of the daily **Summary**
is read by, whose own cooldown is kept the same way, once a day per server and
armed only once it was delivered. A test moves that clock rather than waiting
out a cooldown or the hour.

Owned by `src/monitor/server-sending.ts`.

## Job memory

What the bot remembers about one server's jobs across cycles and restarts: the
result each job was last reported with, and the **Retrying run** of each job
Veeam is still retrying. One module per server, handed its part of the state
file; a job deleted in Veeam, or a server taken off the list, takes both
along. They were two modules once, and the second, copied from the first,
missed being pruned with its server.

The file keeps the two parts where older versions wrote them, `jobResults`
and `retrying`, so a version rolled back to reads what it knows. They are
checked entry by entry on the way in: an entry this version would not have
written is left out and said, rather than failing the file — which would
cost the chats, topics and live messages beside it for the sake of one job.

Owned by `src/telegram/job-memory.ts`.

## Summary

Where every job stands, counted in one pass over the job list: how many
succeeded, warned, failed, are running, have never run, and which jobs are
behind the bad numbers.

It is a **standing**, not a period. "Сводка за сутки" was the old name and the
wrong claim: nothing is windowed, every figure comes from each job's own
`lastResult`, and a job that failed on Friday and has not run since is still
counted as failed on Monday. That is the point of it — 🚨 Alerts reports
**transitions**, so a permanently broken job appears there once and never again.

One event, two deliveries: `digestEvent` builds it, the daily message routes it
at `TELEGRAM_DIGEST_HOUR`, and `/digest` renders the same event straight back to
whoever asked. They were briefly two renderings of one set of figures and began
to differ within a day; there is now nothing that can differ. With several
servers both put the server's name first in the title, by the rule the alerts
are titled by.

The running count comes from the union of job status and Working sessions, not
from the status alone — see `isRunningNow`. Counting it separately here is what
let the ▶️ slot and the summary report different numbers of running jobs on the
same estate at the same moment. The Working sessions are one read a cycle,
`workingSessions` on the **Estate reader** — every page, then the active-state
check — shared by ▶️, 📈 and the daily Summary; `/digest` makes the same read.
They used to be read twice a cycle with two ideas of "Working".

When that read fails the count falls back to job status alone, and the
Summary says so beside the figure ("только по статусу заданий") instead of
sending the smaller number as the whole truth; the cycle's health carries the
error too.

Owned by `src/estate/digest.ts`.

## Job card

Everything known about one job, gathered for somebody who asked about it by
name. Five sources, one message: its runtime state, its **configuration**
(schedule, retry, repository, proxies, retention, mode, the machines it
protects), its recent **Runs**, the per-object detail of the newest bad run,
and its restore-point depth and **Cadence** from the last **Evidence** scan.

The per-object detail is the part nothing else in the service has: Veeam
reports a failure against the *job*, and "which machine" is the next question
every single time. It is read only while the job is actually failing — a
recovered job's failures are already in its run list — and comes back empty
when the run never reached an object at all, which is itself the answer.

The **Settings** are strings by the time they reach the card: deciding that
`dailyKind: SelectedDays` with three days means "пн, ср, пт в 03:12" is a
reading of Veeam's schedule model and lives with the module that models
schedules.

Its Runs come from the job's newest thirty sessions — the alert counts its
**Attempt** from the same read. When the read stops at that limit, the oldest
Run in it may be cut short, and is left out rather than listed with fewer
attempts than it had. Six sessions used to be read: one night of a job that
retries, and half of the night before.

The **Run speed** says how fast the newest finished Run went and what held it
back, from its first Attempt: a retry goes back only for the machines that
failed, and says nothing of the rest. The session's own log carries Veeam's
verdict ("Load: Source 3% > Proxy 0% > Network 7% > Target 97%", "Primary
bottleneck: Target"); each machine's log names the proxy and transport mode of
every disk and the gateway that wrote the repository. OPS_Exchange's said its
Full had been read over NBD by "VMware Backup Proxy" — the Veeam server itself
— for days, which is what the card now says of it. The logs of the thirty
longest machines are read, six at a time, by the **Job reads**, only when
somebody asks. In a vCloud job each vApp has a task of its own that reports
its machines' bytes over again; it is known by its log or by a machine naming
it its owner, and where one was not recognised the bytes are not added up at
all rather than counted twice. What held the run back is the stage Veeam
blamed, "Primary bottleneck: Target", by one rule (`bottleneckOf`) that the
Job report reads its runs by too. Owned by `src/estate/run-speed.ts`.

Every live slot is an aggregate; this is the only thing in the service that
answers about a single job. The name is matched approximately — whole name,
then containment, then every word of the query appearing somewhere — because
the name arrives half-remembered. Several matches are listed, never resolved by
guessing.

Owned by `src/estate/job-card.ts`.

## Job reads

What a **Job alert**, a **Job card**, the **Job report** and the **Points
report** ask Veeam about one job: its newest attempts, with their messages as worth showing; its own
configuration, the retry policy in it; how the machines of one attempt ended,
and why; what Veeam wrote while running one attempt — its log, its machines,
the logs of the longest of them — which the card's **Run speed** is read
from; and its history over a period — the attempts and their machines, the
logs that say why, the configuration, what held the newest runs back, and
what could not be read. Best effort, all but the history's attempts: an alert
or a card without one of them is still the answer, and a history without its
attempts is no report.

How much is asked and how fast is the reads' own: thirty sessions for a card
or an alert, five hundred for a month, the machines of its newest sixty, six
requests at a time. So is a server whose REST API is 1.1, which has no task
sessions: a card's run has no machines then, only its log, and a month's
machines are what each session's log says of them. What Veeam would not give
is said, never left an empty place — the Job report took that for a machine
never saved.

The alert used to ask them of the whole module behind the Job card — three
methods made public for it beside the card's answers — and its tests had to
stand up a server and write Veeam's paths, session by session, to say what a
night of retries looked like. The Job report and the card's speed read past
the seam afterwards, with limits, a pace and a reading of 1.1 each of its
own. Two adapters sit behind the seam: Veeam's, and the one a test hands in,
which answers what the test says happened. Where the retry policy comes from
is still the alert's to decide (see ADR 0001); the reads only answer.

Owned by `src/estate/job-reads.ts`.

## Inventory

The names behind the ids a job points at — repositories and proxies. A job
configuration says `backupRepositoryId: 60df9772-…` and nothing else, and no
part of that is worth showing anybody.

Read once and kept for half an hour, because this is the part of the estate
that does not change. A failed read keeps the previous names rather than
clearing them: last month's name is far closer to the truth than a GUID.

Owned by `src/veeam/inventory.service.ts`, which keeps what the **Estate
reader**'s `inventoryNames` reads.

## Server

One Veeam Backup & Replication server the bot watches, listed in
`VEEAM_SERVERS`. It has a **name** — what the alerts, the server menu and the
**Live slots** say — and a **key**: short, ASCII, derived from the name, and
what a **Button** and the state file address the server by. Renaming a server
changes its key, and the bot learns its jobs again, quietly.

Everything a server is read with is its own: token, **Estate reader**,
**Inventory**, **Evidence**, and the job results a **Transition** is decided
against. Nothing is shared but the monitor account and the API version, and
not even the account for a server outside the domain, which has its own. A
server that has never been observed is seeded quietly, whatever the others
remember: a job that was already failing when the server was added is not news.

Servers of one estate run different Veeam builds. Each is spoken to in the
REST API version of its own build: the configured one, until the server refuses
it and names the ones it speaks, and then the newest of those. An old one may
also insist on SHA-1 signatures in the TLS handshake and reset the connection
without them; `VEEAM_LEGACY_TLS` names the servers that are offered them.

Every server is watched every cycle — reachability and sign-in (its **Server
watch**), job states, repositories — and its alerts carry its name first in the title, when there is
more than one: `BAAS · Files — failed`, with cooldowns of its own (its **Server
sending**). The daily **Summary** goes out once per server.

Owned by `src/veeam/servers.ts` (`VeeamServers`) and, with its Evidence and
job answers, `src/estate/server-estates.ts` (`ServerEstates`).

## Selected server

The one **Server** the **Live slots**, `/digest` and `/job` show. The first in
the list until somebody picks another with `/servers`; one for the whole group,
and kept across a restart. Selecting redraws the slots at once rather than at
the next tick.

It decides what is shown, never what is watched: alerts come from every server
whichever is selected. What it does decide is which server pays for the reads
only the slots need — the **Evidence** scan and the Working sessions. A server
not selected keeps the Evidence of its last scan, and an alert's retry policy
comes from the job's own configuration when there is none.

A job's **Button** names the server the job is on, so pressing it after another
server was selected still opens the job it was labelled with. A Button from
before there was a list names none, and opens the job on the Selected server.
Which server a question is about is the **Estate answers**'. Which one is
selected — the one chosen, or the first while none chosen is still listed —
is one rule, `selected` on `ServerEstates`, read by the slots and the answers
alike; written in both, it was two places to forget a server taken off the
list.

## Estate reader

Everything the service reads from Veeam, by name: the job states, one job's
recent sessions, the Working sessions, a session's tasks, one job's
configuration and all of them, repository states, backups, restore points,
every session (the **Evidence**'s), and the **Inventory** names. The paths, the
parameters, paging and the monitor account's token are inside; no caller builds
a path or holds a token. What it hands out is translated once — a **Job**; a
session's and a task's result lower-cased, and its end there only once it has
ended.

Veeam's times are read by one rule, `instantOf`: a session's carries its
offset; a task's and a backup file's carry none and are the Veeam server's own
clock, taken to be in `TELEGRAM_TIMEZONE`; and "not yet" is nothing,
`0001-01-01T00:00:00` — the REST API's own example — or a day in 1900. How
long Veeam says a machine took is `durationOf`. Each reader used to decode
them for itself: the Session report took a machine's end of 0001 for a real
one, and the Job reads and the Session history passed any placeholder on as
an end, which an alert and a Job card read as a session that was over.

Every request asks the auth service for its token, which is cached. The token
used to be a string fetched at the start of a cycle and passed from reader to
reader: a refused call was retried with a fresh one, but everything after it
still carried the refused string, and the login-storm guard (one forced sign-in
a minute) then declined to fetch another. One 403 cost the rest of the cycle.

When Veeam refuses a token: if the auth service already holds a different one,
that is used and the guard is not spent; otherwise the guard is asked, and a
request refused alongside one that got there first uses the token that one is
fetching. Exactly one retry. The monitor still decides, once a cycle, whether
the account signs in at all, and passes that on as a yes or no.

Owned by `src/veeam/estate-reader.service.ts`; what it hands out, and how
Veeam's times are read, is `src/veeam/estate.ts`.

## Job

One Veeam job as the service reads it: always an id, one name, one spelling of
its result. A job Veeam gave no name is called by its id — in the alert and the
topic it is routed to, the **Summary**, every **Live slot**, the **Job card**
and its **Button**. `result` is lower-cased, and `none` while a run is going or
before the first; `none` is not a result (see **Attempt**). A job with no id is
left out at the read: nothing could address it, remember it or match a session
to it.

Every reader of Veeam's job state used to decide these for itself: seven
decisions of a name with three answers — "неизвестное задание", "без имени",
the bare id — and `!job.id` guarded against in seven places.

Translated by `jobOf` in `src/veeam/estate.ts`, once, when the **Estate
reader** reads the job states.

## Answer

What a command or a **Button** produces, as opposed to an **event**. An answer
is sent back to the chat and thread the question was asked in; an event goes
through routing to the topic its kind and severity imply.

The distinction is load-bearing for `/digest`: routed as an event, a summary
with nothing wrong in it would be delivered to the recoveries topic by its
severity, nowhere near whoever asked.

An answer carries the ids of whatever it lets the reader ask about next, not
only its text. That is what a **Button** is built from: a rendered job name is
not an address.

A report is answered twice: at once, with what the report says while it is
read — that it is coming, and how long it takes — and then with its file,
the Answer that follows (`later`). Both are the report's own. A job's points
with nothing to draw — no Evidence yet, a replica — are answered once, at
once, with why.

## Rich message

A message in Telegram's rich form (Bot API 10.1) — headings, ruled tables,
a block quotation, folds, a footer — laid out as the first page of a PDF
report is: the title with its colour, the verdict in a word and the facts
that place it under it, the verdict in a sentence set off, sections with
tables, and a footer naming Veeam Backup & Replication, what it is and when.
Every one is built from the pieces in `src/telegram/rich.ts`, so the summary,
the alerts and the cards read as one family, as the reports do; a renderer
that wrote its own `<table>` would start a second look within a week.

It goes beside the plain message, never instead of it: the plain one is what
Telegram is sent when it refuses the rich one, an older Bot API server, and
what `TELEGRAM_RICH_MESSAGES=false` sends. So a rich form says what the plain
one says, laid out, and nothing it does not. Every **event** has one
(`renderRichEvent`); an event with more to lay out than lines gives its own
body, facts and verdict (`richBody`, `richMeta`, `richVerdict`), as a job
alert does. An **answer** carries its own, as the **Job card** does.

The colour goes in the title, not above it as the PDF's kicker: a
notification shows the beginning of a message. A rich message has no colours
of its own — the PDF's coloured verdict is the block quotation's bar and the
🔴🟡🟢 of the plain messages.

## Estate answers

What a command or a **Button** asks about the estate, answered: the
**Summary**, a **Job card** by name or by id, the job menu and the points
menu, a job's restore points and the reports. **The server a question is about** is decided
there, once: the one its Button named, else the **Selected server**. A typed
command names none, nor does a Button from before there was a list; one
naming a server since taken off the list gets the Selected one. With several
servers an answer says first which server it is about, and the Summary says
it in its title, as the daily one does; every answer carries the server's
key for the Buttons under it.

Apart from the cycle: nothing in it watches or keeps anything, so a command
is answered with no monitor behind it, and a test of one builds the server's
estate and nothing more. It used to be the monitor's — nine members of
`Monitor`, each the same pass-through to a server's estate — so every new
command added one to the monitor's interface, to the class behind it and to
the idle monitor, and a test of one command ran a whole cycle first.

Owned by `src/estate/estate-answers.ts`.

## Answer log

The message ids of everything said in General, per chat, so `/clear` has
something to take back. Named for what it first held — the bot's **Answers** —
it now also holds what people type there, the menu keys they press, the
messages that carry the **Menu**, and events the notifier posts to General.
`/clear` used to take back the Answers alone, and left a column of "/digest"
and "/status" with nothing after them.

It exists because the Bot API offers no way to clear a chat: a bot can delete a
message only by id, cannot enumerate history, and loses the right after 48
hours. The set it can ever remove is therefore exactly the set it wrote down as
it went. Two places write: **General** (`src/updates/general.ts`) for what
is said there and what the commands answer, and the notifier for an event
that landed in General. An alert in its topic and a **Live slot** message are never written,
so they are out of reach rather than excluded by a rule somebody has to
remember.

Scoped by thread: General is its own scope, not "everything".

Newest 500 per chat, entries older than 48 hours dropped on read. What /clear
takes back leaves the log whatever became of it; one Telegram was not
answering for is the **Posted message**'s, left to a later pass, and the
answer says how many are.

Owned by `src/telegram/answer-log.ts`. It is persisted in the state file
like everything else, but the state store only hands it its part of the file
and a way to save; the rules above live in the answer log. The **Job
memory**, what the **Server watch** last said, cooldowns and live messages are
split out the same way — `store.jobMemoryOf`, `store.serverMemoryOf`,
`store.cooldowns`, `store.liveMessages` — and the store
itself keeps only the file, the chats and the forum topics.

## Button

One offered next step under an answer. What it means travels in Telegram's
`callback_data`, capped at 64 bytes — so a job is addressed by its GUID and
never by its name, and a button opens the job it was labelled with even if the
estate changed between the message and the press.

The encoding and its reader are one module, `src/updates/keyboard.ts`, because
they are one decision seen twice. Written apart they drift, and nothing fails
until somebody presses one in production. An action the running version does
not recognise — a button on an older message — is acknowledged and ignored
rather than answered by guess.

The **Menu** is the other neighbour: the keyboard under the input field,
which stays until another replaces it. A key sends its label as an ordinary
message, so the label is the address, declared once in `src/updates/menu.ts`
and read back there. The main menu stands for commands; the server menu is a
key per **Server** and one back; the job menu and the points menu a key per
job of the **Selected server**, fifty a page — marked by how Veeam says the
job stands, or by its **Verdict** after a 🗂. Every key of the points menu,
its pages' too, begins with 🗂: that is what tells it from a key of the job
menu with no list to look it up in, and the main menu's «🗂 Точки» is its
whole label. A key pressed by one person changes only that
person's keyboard: the answer replies to the key's message and is selective.
The bot sees these ordinary messages because it administers the group. The
keyboard lives as long as the message that put it there, so the bot keeps that
message: it remembers the newest menu for everybody and looks at it every few
minutes. When Telegram says it is gone, or the layout changed, the menu is
posted again; a restart or a failed look posts nothing. `/clear` takes the old
menus with everything else in General and ends by posting a fresh one.

The **command menu** is the neighbouring idea: the list registered with
`setMyCommands` at startup, which Telegram shows beside the input field. It is
the only place the bot's commands are discoverable without reading `/help`.

Each command is declared once, in `src/updates/commands.ts`: its name, the
hidden spellings (`/start`, `/chatid`), its menu line, its `/help` paragraph,
the Answer it gives and the Button that stands for it. The menu and `/help`
are derived from that list and the dispatch reads it. They were four lists
once, and drifted: the menu said `/clear` worked "в этой теме" while `/help`
said General — the only place any command is answered. A Button kind no
command claims fails the build; a job's own Button carries an id and is the
one that is not a command.

## Setting

One environment variable and the value the service runs on, declared once in
`readConfig`: the variable, its kind, its bounds, its default. Startup's check
(`validateEnvironment`, the `validate` hook) and the config every module reads
(`configuration`, the `load` factory) are the same reading of that declaration.
They used to be two parsers, and startup refused `Single` and `critical,` that
the service would have read fine, and passed `1e3` that it then read as 1.

Harmless variants are read as meant — any case for a fixed choice, surrounding
spaces, an empty item in a list — and a blank variable means its default.
Anything else stops startup, every wrong variable named at once. An integer is
digits with an optional leading minus and nothing else — `TELEGRAM_DIGEST_HOUR=-1`
is how the daily summary is switched off; `1e3`, `12abc` and `1.0` are refused.

The declaration is `src/config/configuration.ts`; the kinds of setting are
`src/config/settings.ts`. The monitor's Veeam account is a Veeam setting and
lives in the `veeam` block; the `telegram` block is Telegram's alone.

## Orphaned chain

A backup chain no live job owns — the job was deleted, what it produced stayed.
Not automatically garbage: a chain kept deliberately after a job was retired
looks exactly like one nobody remembers.
