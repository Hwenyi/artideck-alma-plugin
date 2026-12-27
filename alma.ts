import { homedir } from 'node:os'
import { join } from 'node:path'

export const almaDir = (...parts: string[]) => join(homedir(), '.config/alma', ...parts)
