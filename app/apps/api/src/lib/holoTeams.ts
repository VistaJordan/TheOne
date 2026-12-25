// The Teams message Komobi posts to the Innovation Team's group (0261): an
// Adaptive Card, which both Workflows webhooks and the older connectors take.
// The title and lines carry words people typed, so Markdown links in them are
// broken up: a card must only ever link to OBI. Never the screen picture.

const plain = (s: string): string => s.replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')).replace(/\s+/g, ' ').trim().slice(0, 300);

export function holoTeamsCard(m: { title: string; lines: string[]; url: string }): unknown {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          msteams: { width: 'Full' },
          body: [
            { type: 'TextBlock', size: 'Medium', weight: 'Bolder', text: plain(m.title), wrap: true },
            ...m.lines.map((l) => ({ type: 'TextBlock', text: plain(l), wrap: true, spacing: 'Small' })),
          ],
          actions: [{ type: 'Action.OpenUrl', title: 'Open in OBI', url: m.url }],
        },
      },
    ],
  };
}
