// The JSON the browser sees. Rows use the database's own column names (snake_case) in both stores,
// so the demo store and Supabase produce identical responses.

import { canonicalCategory } from './categories.js';

export function eventView(row, taken) {
  const known = row.max_attendees != null && taken != null;
  const spotsLeft = known ? Math.max(0, row.max_attendees - taken) : null;
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    category: canonicalCategory(row.category),
    start_date: row.start_date,
    end_date: row.end_date,
    location: row.location ?? null,
    image_url: row.image_url ?? null,
    created_at: row.created_at ?? null,
    max_attendees: row.max_attendees ?? null,
    price: Number(row.price),
    spots_left: spotsLeft,
    sold_out: known && spotsLeft === 0,
    cancelled: row.cancelled_at != null,
    cancel_reason: row.cancelled_at != null ? (row.cancel_reason ?? null) : null,
  };
}

export function bookingView(b, event) {
  return {
    id: b.id,
    event_id: b.event_id,
    number_of_attendees: b.number_of_attendees,
    total_price: Number(b.total_price),
    booking_status: b.booking_status,
    booking_date: b.booking_date,
    code: b.code ?? null,
    checked_in_at: b.checked_in_at ?? null,
    // Only a booking that is waiting for payment has a countdown.
    hold_expires_at: b.booking_status === 'pending' ? (b.hold_expires_at ?? null) : null,
    // 'due' while the host still has to send the money back, 'refunded' once they have (listMine fills this in).
    refund: b.refund ?? null,
    event: event && {
      id: event.id,
      title: event.title,
      category: canonicalCategory(event.category),
      start_date: event.start_date,
      end_date: event.end_date,
      location: event.location ?? null,
      image_url: event.image_url ?? null,
      cancelled: event.cancelled_at != null,
      cancel_reason: event.cancelled_at != null ? (event.cancel_reason ?? null) : null,
    },
  };
}

export function attendeeView(a) {
  return {
    booking_id: a.booking_id,
    first_name: a.first_name ?? '',
    last_name: a.last_name ?? '',
    email: a.email ?? '',
    number_of_attendees: a.number_of_attendees,
    total_price: Number(a.total_price ?? 0),
    booking_date: a.booking_date,
    code: a.code ?? null,
    checked_in_at: a.checked_in_at ?? null,
  };
}

/** What the door screen shows after a code is entered. */
export function checkInView(r) {
  return {
    booking_id: r.booking_id,
    first_name: r.first_name ?? '',
    last_name: r.last_name ?? '',
    number_of_attendees: r.number_of_attendees,
    code: r.code,
    checked_in_at: r.checked_in_at,
    already_checked_in: Boolean(r.was_already_in),
  };
}

/** Door staff see names and ticket counts only: no email, price or booking code. */
export function doorGuestView(g) {
  return {
    booking_id: g.booking_id,
    first_name: g.first_name ?? '',
    last_name: g.last_name ?? '',
    number_of_attendees: g.number_of_attendees,
    checked_in_at: g.checked_in_at ?? null,
  };
}

export function doorEventView(e) {
  return { id: e.event_id ?? e.id, title: e.title, start_date: e.start_date, end_date: e.end_date, location: e.location ?? null, role: e.role };
}

/** One row of the host's door-team list: either a person who accepted, or an invite still waiting. */
export function staffRowView(r) {
  const base = { kind: r.kind, id: r.member_id ?? r.id, email: r.email ?? '', label: r.label ?? null };
  return r.kind === 'staff'
    ? { ...base, first_name: r.first_name ?? '', last_name: r.last_name ?? '', added_at: r.added_at }
    : { ...base, created_at: r.added_at ?? r.created_at, expires_at: r.expires_at };
}

export const maskEmail = (email) => `${email.slice(0, 1)}***${email.slice(email.indexOf('@'))}`;

/** A host's public profile. Everything in it was typed by the host to be shown, so all of it is public. */
export function hostView(row) {
  return {
    id: row.user_id,
    display_name: row.display_name,
    bio: row.bio ?? null,
    logo_url: row.logo_url ?? null,
    cover_url: row.cover_url ?? null,
    website_url: row.website_url ?? null,
    instagram_url: row.instagram_url ?? null,
    facebook_url: row.facebook_url ?? null,
    x_url: row.x_url ?? null,
    contact_email: row.contact_email ?? null,
    contact_phone: row.contact_phone ?? null,
  };
}

/** A request to become a host, as the applicant sees it. */
export function applicationView(r) {
  return {
    id: r.id,
    status: r.status,
    brand_name: r.brand_name,
    about: r.about,
    event_types: r.event_types ?? null,
    website_url: r.website_url ?? null,
    instagram_url: r.instagram_url ?? null,
    phone: r.phone ?? null,
    admin_note: r.admin_note ?? null,
    created_at: r.created_at,
    reviewed_at: r.reviewed_at ?? null,
  };
}

/** The same request as an admin sees it: with the person who sent it. */
export function adminApplicationView(r) {
  return { ...applicationView(r), user_id: r.user_id, email: r.email ?? '', first_name: r.first_name ?? '', last_name: r.last_name ?? '' };
}

export function adminUserView(r) {
  return { id: r.id, email: r.email ?? '', first_name: r.first_name ?? '', last_name: r.last_name ?? '', role: r.role, approved: Boolean(r.approved) };
}

export function adminOverviewView(r) {
  const n = (v) => Number(v ?? 0);
  return {
    users: n(r.users),
    organizers: n(r.organizers),
    admins: n(r.admins),
    pending_applications: n(r.pending_applications),
    events: n(r.events),
    upcoming_events: n(r.upcoming_events),
    confirmed_bookings: n(r.confirmed_bookings),
    tickets: n(r.tickets),
  };
}

export function adminActivityView(r) {
  return { id: Number(r.id), action: r.action, admin_email: r.admin_email ?? null, target_email: r.target_email ?? null, detail: r.detail ?? {}, created_at: r.created_at };
}

/** What a person can see and change about themselves. */
export function profileView(p) {
  return {
    email: p.email ?? '',
    first_name: p.first_name ?? '',
    last_name: p.last_name ?? '',
    phone_number: p.phone_number ?? null,
    location: p.location ?? null,
    profile_picture_url: p.profile_picture_url ?? null,
  };
}

/** A host in the "Hosts on digi" strip. */
export function hostCardView(r) {
  return {
    id: r.user_id ?? r.id,
    display_name: r.display_name,
    logo_url: r.logo_url ?? null,
    upcoming: Number(r.upcoming ?? 0),
    followers: Number(r.followers ?? 0),
    approved: Boolean(r.approved),
  };
}

/** One line of an event's public change log: what moved, or that it was cancelled. */
export function changeView(r) {
  return { id: Number(r.id), kind: r.kind, changed_at: r.changed_at, changes: r.changes ?? {}, reason: r.reason ?? null };
}

export function notificationView(r) {
  return { id: Number(r.id), kind: r.kind, title: r.title, body: r.body ?? '', url: r.url ?? null, event_id: r.event_id ?? null, created_at: r.created_at, read: r.read_at != null };
}

/** The person's own notification choices. The number is theirs, so it is sent back to them in full. */
export function prefsView(r) {
  return {
    tickets_push: Boolean(r.tickets_push),
    news_in_app: Boolean(r.news_in_app),
    news_push: Boolean(r.news_push),
    tickets_whatsapp: Boolean(r.tickets_whatsapp),
    whatsapp_number: r.whatsapp_number ?? null,
    whatsapp_consent_at: r.whatsapp_consent_at ?? null,
    push_devices: Number(r.push_devices ?? 0),
  };
}
