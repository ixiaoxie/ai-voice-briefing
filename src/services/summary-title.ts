export function summaryTitle(text: string, provided?: string): string {
  const reading = (provided?.trim() || text.trim())
    .replace(/^[\s#>*“"「]+/, '')
    .replace(/^(?:简报|摘要|总结|结论先说|结论)\s*[:：]\s*/, '');
  const line = reading.split(/[\n。！？!?；;]/u, 1)[0].trim();
  return Array.from(line || reading || '语音简报').slice(0, 28).join('');
}
