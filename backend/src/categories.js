// The categories an organiser can choose, and how older names map onto them.
//
// Events already in a database keep whatever text they were saved with ("Art & culture", "Outdoors"). Nothing is
// rewritten there. The API always shows the current name, and a category typed in either spelling finds the
// same events, so old events keep working and are moved over to the new name the next time they are saved.

export const CATEGORIES = [
  'Music',
  'Sports & Outdoors',
  'Business & Networking',
  'Workshops & Education',
  'Food & Lifestyle',
  'Arts & Culture',
  'Community',
  'Nightlife',
  'Other',
];

// lower case old name -> current name
const OLD_NAMES = new Map([
  ['art & culture', 'Arts & Culture'],
  ['arts and culture', 'Arts & Culture'],
  ['outdoors', 'Sports & Outdoors'],
  ['sports', 'Sports & Outdoors'],
  ['sport', 'Sports & Outdoors'],
  ['business', 'Business & Networking'],
  ['networking', 'Business & Networking'],
  ['workshops', 'Workshops & Education'],
  ['education', 'Workshops & Education'],
  ['food', 'Food & Lifestyle'],
  ['lifestyle', 'Food & Lifestyle'],
]);

/** The current name for a stored or typed category. Unknown text is returned trimmed, empty becomes null. */
export function canonicalCategory(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const key = text.toLowerCase();
  return CATEGORIES.find((c) => c.toLowerCase() === key) ?? OLD_NAMES.get(key) ?? text;
}

/** True when a stored category is the one asked for (either spelling, any capitals). */
export function sameCategory(stored, wanted) {
  const a = canonicalCategory(stored);
  const b = canonicalCategory(wanted);
  return a != null && b != null && a.toLowerCase() === b.toLowerCase();
}
