import { quote } from './runtime'

export const usesDeck = (command: string) => /(?:^|[\s/;&|()])adeck(?:\.cjs)?["']?(?=\s|$)/.test(command)

export function withWriter(command: string, cli?: string, failure?: string) {
  if (!usesDeck(command)) return command
  const prefix = 'export RYUGI_WRITER_AGENT=Alma\n'
  const write = /(?:^|[\s/;&|()])adeck(?:\.cjs)?["']?\s+(?:comment|check|start|write-document)\b/.test(command)
  if (write && !command.startsWith(prefix)) command = prefix + command
  if (!cli && !failure) return command
  const invoke = cli ? `RYUGI_NO_UPDATE_CHECK=1 ${quote(cli)} "$@"` : `printf '%s\\n' ${quote(failure!)} >&2; return 1`
  // Scope routing to this Bash call. Leave quoted text and non-Artideck node calls intact.
  const node = command.includes('adeck.cjs') ? `node() {
  case "$1" in
    */artifacts/app/adeck.cjs|app/adeck.cjs|./app/adeck.cjs) shift; adeck "$@" ;;
    *) command node "$@" ;;
  esac
}\n` : ''
  return `adeck() { ${invoke}; }\n${node}${command}`
}
