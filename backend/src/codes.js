import { randomInt } from 'node:crypto';

// Same alphabet as the database: no 0/O/1/I/L, so a code read aloud at the door is hard to get wrong.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BODY = /^[A-HJ-KM-NP-Z2-9]{6}$/;

/** A new booking code like ENT-7K2M9Q. `isTaken` lets the demo store keep codes unique. */
export function generateCode(isTaken = () => false) {
  for (;;) {
    let body = '';
    for (let i = 0; i < 6; i += 1) body += ALPHABET[randomInt(ALPHABET.length)];
    const code = `ENT-${body}`;
    if (!isTaken(code)) return code;
  }
}

/** Accepts "ent-7k2m9q", " 7K2M 9Q " or "ENT7K2M9Q" and returns "ENT-7K2M9Q", or null if it cannot be a code. */
export function normalizeCode(input) {
  const raw = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (BODY.test(raw)) return `ENT-${raw}`; // typed without the prefix (checked first: a body can itself start with "ENT")
  if (raw.startsWith('ENT') && BODY.test(raw.slice(3))) return `ENT-${raw.slice(3)}`;
  return null;
}
