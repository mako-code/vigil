/**
 * Tag colours: the tag's dot in lists, chips and the tags page. Each name is drawn in the hue it says, from Etro's
 * label hues (--label-1 … --label-7: violet, teal, orange, green, pink, blue, gold, measured for contrast in both themes)
 * and its status colours, so a tag looks the same whatever pair the theme wears.
 */
const mix = (a: string, b: string, at = 50) => `color-mix(in oklab, var(${a}) ${at}%, var(${b}))`;
const TAG_SWATCH: Record<string, string> = {
  Slate: 'var(--muted-foreground)',
  Red: 'var(--destructive)',
  Orange: 'var(--label-3)',
  Amber: 'var(--warning)',
  Yellow: 'var(--label-7)',
  Lime: mix('--label-4', '--label-7'),
  Green: 'var(--label-4)',
  Emerald: mix('--label-4', '--label-2'),
  Teal: 'var(--label-2)',
  Cyan: mix('--label-2', '--label-6'),
  Sky: mix('--label-6', '--label-2', 65),
  Blue: 'var(--label-6)',
  Indigo: mix('--label-6', '--label-1'),
  Violet: 'var(--label-1)',
  Purple: mix('--label-1', '--label-5', 65),
  Fuchsia: mix('--label-5', '--label-1', 65),
  Pink: 'var(--label-5)',
  Rose: mix('--label-5', '--destructive'),
};
export const tagColor = (name: string | undefined) => TAG_SWATCH[name ?? 'Slate'] ?? TAG_SWATCH.Slate;
