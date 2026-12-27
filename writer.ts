export function withWriter(command: string) {
  const prefix = 'export RYUGI_WRITER_AGENT=Alma\n'
  if (command.startsWith(prefix) || !/(?:^|[\s/;&|()])adeck(?:\.cjs)?["']?\s+(?:comment|check|start|write-document)\b/.test(command)) return command
  return prefix + command
}
