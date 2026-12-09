// Which clients are a person's (Elise, 2026-12-09).
//
// "Their clients" are the clients assigned to them in Admin › Users
// (`principal_client`, 0072) AND, for a salesperson, every client whose
// account team names them in the Sales seat (Clients › a client › Account
// team, `client_team.sales`, 0096): "by their clients, we mean the clients
// where Ro and Teresa are the sales people".
//
// The Sales seat holds a name as typed (often a first name, "Rocio"), so it
// is matched loosely: case, spaces, punctuation and doubled letters ignored,
// against the person's display name or its first word ("Roccio Diaz" answers
// to "Rocio"). Only people whose role is `sales` are matched by the seat, so a
// dispatcher sharing a first name never gains a salesperson's clients. "House"
// and a blank seat name nobody.

/** A name reduced for the loose match: letters only, lower case, runs of the
    same letter folded to one. */
export function looseNameSql(expr: string): string {
  return `regexp_replace(regexp_replace(lower(COALESCE(${expr}, '')), '[^a-z]', '', 'g'), '(.)\\1+', '\\1', 'g')`;
}

/** Pure twin of looseNameSql, for tests and the browser-free checks. */
export function looseName(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1');
}

/**
 * SELECT of the client ids that are the person's. `pid` is a SQL expression
 * for their principal id (a bound parameter or a column).
 */
export function personClientIdsSql(pid: string): string {
  const seat = looseNameSql('cs.sales');
  return `SELECT pc.client_id FROM principal_client pc WHERE pc.principal_id = ${pid}
          UNION
          SELECT cs.client_id
            FROM client_team cs
            JOIN principal sp ON sp.id = ${pid} AND sp.role = 'sales'
           WHERE ${seat} NOT IN ('', 'house')
             AND ${seat} IN (${looseNameSql('sp.display_name')}, ${looseNameSql(`split_part(btrim(sp.display_name), ' ', 1)`)})`;
}

/** SELECT of the lower-cased, trimmed names of the person's clients, the form
    work orders are matched on (`lower(btrim(task.client))`, the 0062 join). */
export function personClientNamesSql(pid: string): string {
  return `SELECT lower(btrim(pcn.name)) FROM client pcn
           WHERE pcn.deleted_at IS NULL AND pcn.id IN (${personClientIdsSql(pid)})`;
}
