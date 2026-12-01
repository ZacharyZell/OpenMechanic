/**
 * Escapes a single CSV cell per RFC-4180 while neutralizing OWASP spreadsheet
 * formula-injection triggers (`=`, `+`, `-`, `@`, `\t`, `\r`), including after
 * leading whitespace/control/NBSP characters.
 */
export function escapeCsvCellRfc4180(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  const neutralized = /^[\u0000-\u0020\u00A0]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (
    neutralized.includes(',') ||
    neutralized.includes('"') ||
    neutralized.includes('\n') ||
    neutralized.includes('\r')
  ) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Serializes headers and rows into an RFC-4180 CSV string with CRLF line endings.
 */
export function serializeCsvRfc4180(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [
    headers.map(escapeCsvCellRfc4180).join(','),
    ...rows.map((row) => row.map(escapeCsvCellRfc4180).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
