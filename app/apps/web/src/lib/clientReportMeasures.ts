import {
  REPORT_ON_SITE_HOURS,
  REPORT_P1_HOURS,
  REPORT_PROJECT_FROM,
  REPORT_RECURRING,
  REPORT_REPEAT_DAYS,
} from '@theone/shared';

export type MeasureSource = 'Ecotrak' | 'ClickUp' | 'OBI' | 'the client’s emails';
/** The names as they are on the page, where the figure comes from, and its rule. */
export type Measured = readonly [names: readonly string[], from: readonly MeasureSource[], rule: string];

const project = `$${REPORT_PROJECT_FROM.toLocaleString('en-US')}`;

/**
 * How each number on the client dashboard is measured, for its User help. For
 * people who are not technical: conditions only, never how the page works. The
 * rules themselves are in shared `clientReport.ts`: change one there and its
 * line here. A card with no line here fails the test.
 */
export const MEASURED: readonly (readonly [title: string, lines: readonly Measured[]])[] = [
  ['For every number', [
    [['Which work orders count'], ['Ecotrak'], 'Every work order the client gave us on Ecotrak, accepted or not.'],
    [['Received, and the months'], ['Ecotrak'], 'When the client assigned the job to us, Eastern time. Every chart by month uses the month received.'],
    [['Average per month'], ['Ecotrak'], 'Finished months only. The current month is left out, because it would pull the average down.'],
    [['Average and median'], [], 'The average is the total divided by the number of jobs. The median is the middle one: half are below it, half above, so a few extreme jobs hardly move it.'],
    [['Times'], [], 'Real time, with nights and weekends counted. A job missing the start or the end is left out.'],
    [['Status, location, state, trade and priority'], ['Ecotrak'], 'As they are on Ecotrak now. Only the Status in OBI chart comes from OBI.'],
    [['ClickUp and OBI'], ['ClickUp', 'OBI'], 'Used only for what Ecotrak does not have: cost, billed for incurred, the calls to the stores, and visits nobody marked on Ecotrak.'],
  ]],
  ['Work orders', [
    [['Work orders received so far'], ['Ecotrak'], 'All the work orders received, cancelled and not accepted included.'],
    [['Accepted', 'Waiting for us', 'Not accepted'], ['Ecotrak'], 'Accepted: we accepted it, or it moved further along. Waiting for us: it still needs our answer. Not accepted: cancelled or rejected before we accepted it.'],
    [['Average start to finish'], ['Ecotrak'], 'From the job assigned to us to its invoice submitted.'],
    [['Average completion time'], ['Ecotrak'], 'The same number as Average time to finish a job, in Speed.'],
  ]],
  ['Cost and profit', [
    [['Total invoiced', 'Average total invoiced'], ['Ecotrak'], 'The amount of the invoice on Ecotrak. An invoice that was rejected still counts; a job marked as needing no invoice does not. The average covers jobs that are completed and invoiced.'],
    [['Average and median invoiced, work orders and projects'], ['Ecotrak'], `A job invoiced for ${project} or more is a project, below that it is a work order. Completed and invoiced jobs only.`],
    [['Cost'], ['ClickUp'], 'The cost entered on ClickUp. A job split in several parts is added up. A job with no cost entered is left out.'],
    [['Profit'], ['Ecotrak', 'ClickUp'], 'Invoiced on Ecotrak minus cost on ClickUp, only for jobs that have both.'],
    [['Quote total'], ['Ecotrak'], 'The total of the proposal on Ecotrak, rejected ones included.'],
    [['Completed and invoiced, or all jobs'], ['Ecotrak'], 'Completed and invoiced: the job is Completed and has an invoice on Ecotrak. All jobs also counts the open ones that already have an amount.'],
  ]],
  ['Proposals', [
    [['Needed a proposal'], ['Ecotrak'], 'We sent a proposal for the job, or started one.'],
    [['Work exceeded the NTE'], ['Ecotrak'], `We sent the first proposal between our check-in and our check-out. When there is no check-out, it counts only if we sent it within ${REPORT_ON_SITE_HOURS} hours of the check-in: a safety limit, in case someone forgot to check out.`],
    [['Required quote approval'], ['Ecotrak'], `We sent the first proposal after checking out, or before any visit. With no check-out and a proposal sent more than ${REPORT_ON_SITE_HOURS} hours after the check-in we cannot tell, so the job is in neither.`],
    [['Proposals sent', 'Approved'], ['Ecotrak'], 'Approved is out of all the proposals sent, the ones still waiting for an answer included.'],
    [['Revisions per rejected job'], ['Ecotrak'], 'How many times we sent a proposal again after a rejection, divided by the jobs rejected at least once. Several edits before one sending count as one.'],
    [['Average quote turnaround', 'Median quote turnaround'], ['Ecotrak'], 'From our first check-in to the first proposal sent. A quote sent before any check-in is left out.'],
    [['Client approval time'], ['Ecotrak'], 'From the last time we sent the proposal before the approval, to the approval.'],
    [['Quotes still to send'], ['Ecotrak'], 'Open jobs where we started a proposal and have not sent it yet.'],
    [['Quotes above the NTE'], ['Ecotrak'], 'The quote total compared with the NTE at the moment we first sent it, because Ecotrak raises the NTE when the client approves.'],
  ]],
  ['Speed', [
    [['Average time to accept', 'Median time to accept', 'Slowest to accept'], ['Ecotrak'], 'From the job assigned to us to our own acceptance.'],
    [['Average time to finish a job', 'Median time to finish a job', 'Slowest to finish'], ['Ecotrak'], 'From the job assigned to us to Completed. A job reopened and finished again counts to its last finish.'],
    [['P1: average response time', 'P1: median response time'], ['Ecotrak'], 'For emergencies (L1 on Ecotrak): from the job assigned to us to our first check-in.'],
    [[`P1 within ${REPORT_P1_HOURS} hours`], ['Ecotrak'], `Emergencies we checked in to within ${REPORT_P1_HOURS} hours, out of the emergencies with a check-in.`],
    [['No check-in on Ecotrak'], ['Ecotrak'], 'Emergencies never marked Arrived, cancelled ones left out.'],
    [['Outliers', 'Limit'], ['Ecotrak'], 'Jobs that took far longer to accept than usual. Leaving out the fastest and the slowest quarter shows our usual range; the limit is the top of that range plus three times its width. Filters do not change the limit.'],
    [['Normal hours and after hours'], ['Ecotrak'], 'By when the job was assigned to us. Normal hours are 9 AM to 6 PM Eastern, weekends included.'],
    [['Average with outliers', 'Average without outliers'], ['Ecotrak'], 'The average time to accept with every job, then without the outliers.'],
  ]],
  ['First time fix', [
    [['First time fix rate'], ['Ecotrak', 'ClickUp', 'OBI'], 'Completed jobs with one check-in and nothing showing that we went back, out of all completed jobs. Jobs billed for incurred are left out of both. A completed job with no check-in counts in the total, but not as fixed first time.'],
    [['Needed more than one visit'], ['Ecotrak', 'ClickUp', 'OBI'], 'A second check-in on Ecotrak or in OBI; Not Fixed or Return Visit Required on Ecotrak; Return Trip Needed on ClickUp, or Waiting for Parts after the first check-in; or an OBI check-out for a return trip or parts.'],
    [['Why we needed more than one visit'], ['Ecotrak', 'ClickUp'], 'One reason per job, the first that fits: the client said it was not fixed, it needed a proposal, it waited for parts, another reason.'],
    [['Average visits per job'], ['Ecotrak', 'OBI'], 'Check-ins per completed job, over the jobs with at least one. Signs of a return with no second check-in count as two visits.'],
    [['Client said it was not fixed'], ['Ecotrak'], 'Completed jobs that were marked Not Fixed on Ecotrak at some point.'],
    [['Billed for incurred'], ['ClickUp'], 'Completed jobs with the Bill For Incurred box ticked on ClickUp.'],
  ]],
  ['Repeat issues', [
    [['Repeat calls'], ['Ecotrak'], 'Reopened jobs and new work orders for the same problem, out of all jobs not cancelled. A job that is both counts once, as reopened.'],
    [['Reopened after completion'], ['Ecotrak'], 'We checked in again on a work order that was already completed.'],
    [['New work order'], ['Ecotrak'], `Another work order for the same asset at the same store, within ${REPORT_REPEAT_DAYS} days of the one before.`],
    [['Recurring issues'], ['Ecotrak'], `The same asset at the same store ${REPORT_RECURRING} times or more. Every work order counts as one, and so does every reopening.`],
  ]],
  ['Store feedback', [
    [['The answer of a store'], ['ClickUp'], 'What our team writes in MoD Call after calling the store. When no result was picked, we use the MoD Call Notes, if they say what the manager told us.'],
    [['Happy stores'], ['ClickUp'], 'Stores that said the job was done well, out of the stores that answered.'],
    [['Stores that answered', 'No answer yet'], ['ClickUp'], 'Out of the completed jobs that needed a call. Billed for incurred needs none, unless the store was called anyway.'],
    [['Told us about a problem'], ['ClickUp'], 'Any problem the store told us about, out of the stores that answered: solved, not solved, or not part of our work.'],
    [['Problems resolved'], ['ClickUp'], 'Problems marked as resolved, out of the problems reported.'],
  ]],
  ['Follow-ups', [
    [['Follow-ups from the client'], ['Ecotrak', 'the client’s emails'], 'Messages where the client had to come back to us: for news we owed them, something late, or a problem still there. A first request, a normal reply or a question about details does not count.'],
    [['Several messages'], ['Ecotrak', 'the client’s emails'], 'Messages on the same job within one hour count once, and so does the same message received twice.'],
    [['By email', 'On Ecotrak'], ['Ecotrak', 'the client’s emails'], 'Where the client wrote it. Phone calls and text messages are not counted.'],
    [['Work orders with a follow-up'], ['Ecotrak', 'the client’s emails'], 'Each work order counts once, however many times they followed up on it. A message that names no work order is only in the total.'],
    [['Months'], [], 'The month the client wrote, not the month the job was received.'],
  ]],
  ['IVR compliance', [
    [['First check-in'], ['Ecotrak'], 'The first time the job was marked Arrived.'],
    [['Scheduled day'], ['Ecotrak'], "The arrival date we set, as it stood at the first check-in. Ecotrak's own date does not count."],
    [['Due date'], ['Ecotrak'], 'The date Ecotrak gave from the priority, before we changed it.'],
    [['Arrived on or before the scheduled day'], ['Ecotrak'], "First check-in against the scheduled day, for jobs we set a date on. Days are the store's own."],
    [['Arrived on or before the due date'], ['Ecotrak'], 'First check-in against the due date.'],
    [['Scheduled on or before the due date'], ['Ecotrak'], 'The scheduled day against the due date, for jobs we set a date on.'],
    [['Completed, no check-in'], ['Ecotrak'], 'Counts against us in both check-in percentages.'],
    [['No date set by us'], ['Ecotrak'], "Jobs we checked in to with only Ecotrak's own date. They are not in the scheduled day percentages."],
  ]],
  ['Invoicing', [
    [['Average time to invoice', 'Median time to invoice', 'Slowest'], ['Ecotrak'], 'From Completed to the first time we submitted the invoice. An invoice rejected and sent again keeps its first date. A reopened job counts from the last finish before the invoice.'],
    [['Invoiced within 1 day'], ['Ecotrak'], 'Invoices submitted within 24 hours of Completed, out of all invoices submitted.'],
    [['Not invoiced yet'], ['Ecotrak'], 'Completed jobs with no invoice on Ecotrak. Jobs marked as needing no invoice are left out.'],
    [['Invoices rejected'], ['Ecotrak'], 'Invoices the client rejected at least once, out of all the invoices submitted. An invoice approved first and rejected later counts too.'],
    [['Average time to send again', 'Median time to send again'], ['Ecotrak'], 'From the client rejecting the invoice to us sending it again. An invoice rejected twice counts twice, each with its own time.'],
    [['Rejected, waiting for us'], ['Ecotrak'], 'Invoices that are rejected now and that we have not sent again, with their total and how long the oldest has waited.'],
  ]],
];
