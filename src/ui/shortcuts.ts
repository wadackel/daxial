/** The shortcuts list. Each line is pressed with the keys it shows in `shortcuts-list.test.tsx`, a line under Everywhere on every screen. */
export const SHORTCUT_GROUPS: { title: string; lines: [string, string[]][] }[] = [
  {
    title: 'Everywhere',
    lines: [
      ['Commands', ['⌘K']],
      ['Save', ['⌘S']],
      ['Discard changes', ['⌘⇧Z']],
      ['Next screen, previous screen', ['⌘]', '⌘[']],
      ['This list', ['?']],
      ['Close, cancel', ['Esc']],
    ],
  },
  {
    title: 'Keymap',
    lines: [
      ['Move across keys', ['←', '↑', '↓', '→']],
      ['Add the next key to the selection', ['⇧←', '⇧↑', '⇧↓', '⇧→']],
      ['Stop waiting for a key after a click, so the shortcuts below work', ['Esc']],
      ['Wait for a key again', ['Enter']],
      ['Clear the selection', ['Esc']],
      ['Search for a key by name', ['/']],
      ['Make the keys fall through', ['⌫']],
      ['Make the keys do nothing', ['X']],
      ['Select the whole layer', ['⌘A']],
      ['Copy, paste the selected keys', ['⌘C', '⌘V']],
      ['Go to a layer', ['0', '–', '9']],
      ['Rename the layer', ['F2']],
    ],
  },
  {
    title: 'Lists and tables',
    lines: [
      ['Previous, next item in a list', ['↑', '↓']],
      ['Move across the turns of an encoder', ['←', '↑', '↓', '→']],
      ['Move a point of a speed curve', ['←', '↑', '↓', '→']],
      ['Move a point ten steps', ['⇧←', '⇧↑', '⇧↓', '⇧→']],
      ['Previous, next option in a row of choices', ['←', '→']],
      ['Leave a search or a text field as it was', ['Esc']],
    ],
  },
  {
    title: 'Numbers',
    lines: [
      ['One step up or down', ['↑', '↓']],
      ['Ten steps', ['⇧↑', '⇧↓']],
      ['Apply', ['Enter']],
    ],
  },
]
