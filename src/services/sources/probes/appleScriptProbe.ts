import { CommandRunner, readCommandOutput, runCommand } from './commandProbe';

export interface MusicPlayback {
  playerState: string;
  track: string | null;
}

/** Read state and metadata in one process, without launching a closed player. */
export async function readMusicPlayback(application: 'Spotify' | 'Music', runner: CommandRunner = runCommand): Promise<MusicPlayback | null> {
  const output = await readAppleScriptOutput([
    `if application "${application}" is running then`,
    `tell application "${application}"`,
    'set playback_state to player state as text',
    'if playback_state is not "playing" then return playback_state',
    'set track_artist to artist of current track',
    'set track_name to name of current track',
    ...(application === 'Spotify' ? [
      'if track_artist = "" then set track_artist to album of current track',
    ] : []),
    'return playback_state & linefeed & track_artist & " - " & track_name',
    'end tell',
    'end if',
  ], runner, 'playback');
  if (!output) return null;

  const separator = output.indexOf('\n');
  return {
    playerState: (separator === -1 ? output : output.slice(0, separator)).trim().toLowerCase(),
    track: separator === -1 ? null : output.slice(separator + 1).trim() || null,
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function buildAppleScriptCommand(lines: string[]): string {
  return ['osascript', ...lines.map(line => `-e ${shellQuote(line)}`)].join(' ');
}

export async function readAppleScriptOutput(
  lines: string[],
  runner: CommandRunner = runCommand,
  step = 'applescript'
): Promise<string | null> {
  return readCommandOutput(buildAppleScriptCommand(lines), runner, { step });
}
