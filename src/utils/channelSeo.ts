export function buildChannelFixedDescription({
  channelName,
  emissionTitles = [],
  maxEmissions = 4,
}: {
  channelName: string;
  emissionTitles?: Array<string | null | undefined>;
  maxEmissions?: number;
}): string {
  const cleanName = (channelName || 'este canal').trim();

  const seen = new Set<string>();
  const uniqueEmissions: string[] = [];
  for (const rawTitle of emissionTitles) {
    const cleaned = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueEmissions.push(cleaned);
    if (uniqueEmissions.length >= maxEmissions) break;
  }

  const base = `Medición de audiencia en vivo, engagement (likes, chat y superchats) y auditoría de publicidad y PNT de ${cleanName}.`;

  if (uniqueEmissions.length > 0) {
    const quotedList = uniqueEmissions.map((t) => `"${t}"`).join(', ');
    return `${base} Emisiones: ${quotedList}.`;
  }

  return base;
}
