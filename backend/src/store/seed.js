// SAMPLE DATA for demo mode only. With Supabase configured none of this is used:
// the site shows the events in your database.

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Demo mode only: sign in with these to try the organizer area without a database. */
export const demoHost = { email: 'host@demo.test', password: 'demo-host-pass', first_name: 'Amani', last_name: 'Host', phone_number: null };

/** Demo mode only: sign in with this to try the admin area (requests to host, people and roles). */
export const demoAdmin = { email: 'admin@demo.test', password: 'demo-admin-pass', first_name: 'Neema', last_name: 'Admin', phone_number: null };

/** Demo mode only: a request to host that is already waiting for an admin, sent by the guest at this position in demoAttendees. */
export const demoApplicant = {
  guest: 0,
  request: {
    brand_name: 'Wanjiru Bakes',
    about: 'I teach weekend baking classes for beginners in Nairobi and want to sell tickets for small groups of ten.',
    event_types: 'Workshops, classes',
    website_url: null,
    instagram_url: 'https://instagram.com/wanjirubakes',
    phone: null,
  },
};

/** Demo mode only: a profile for the demo host, so the host card and host page have something to show. */
export const demoHostProfile = {
  display_name: 'Amani Collective',
  bio: 'We run small, friendly events around Nairobi: workshops, food walks and community meet-ups. Come on your own, leave with new friends.',
  logo_url: null,
  cover_url: null,
  website_url: 'https://example.com',
  instagram_url: 'https://instagram.com/amanicollective',
  facebook_url: null,
  x_url: null,
  contact_email: 'hello@example.com',
  contact_phone: null,
};

export const demoAttendees = [
  ['Wanjiru', 'Kamau'], ['Otieno', 'Odhiambo'], ['Fatuma', 'Hassan'], ['Brian', 'Mwangi'], ['Zawadi', 'Njeri'],
  ['Kevin', 'Kiprop'], ['Aisha', 'Mohamed'], ['Peter', 'Wafula'], ['Grace', 'Achieng'],
].map(([first_name, last_name], i) => ({
  email: `${first_name.toLowerCase()}.${last_name.toLowerCase()}@demo.test`,
  password: `demo-guest-pass-${i}`,
  first_name,
  last_name,
  phone_number: null,
}));

export function sampleEvents(now = new Date()) {
  const midnight = new Date(now);
  midnight.setUTCHours(0, 0, 0, 0);
  const at = (days, hourUtc, hours) => ({
    start_date: new Date(midnight.getTime() + days * DAY + hourUtc * HOUR).toISOString(),
    end_date: new Date(midnight.getTime() + days * DAY + (hourUtc + hours) * HOUR).toISOString(),
  });
  // hourUtc is East Africa Time minus 3, so 15 = 18:00 in Nairobi.
  const base = { organizer_id: 'demo-host', image_url: null };
  const events = [
    { ...base, id: 'nairobi-afterglow', title: 'Nairobi Afterglow', category: 'Music', location: 'Westlands, Nairobi', price: 1200, max_attendees: 300, ...at(6, 15, 6),
      description: 'Golden-hour sets from live bands and local DJs on an open-air terrace.\n\nGates open at 6 pm. Food trucks and a full bar on site.' },
    { ...base, id: 'makers-market', title: 'The Makers Market', category: 'Art & culture', location: 'Karen, Nairobi', price: 0, max_attendees: null, ...at(9, 6, 8),
      description: 'Independent ceramicists, print studios, jewellers and food stalls under one roof.\n\nCome for the browsing, stay for the coffee.' },
    { ...base, id: 'coastline-run-club', title: 'Coastline Run Club', category: 'Outdoors', location: 'Diani Beach, Kwale', price: 500, max_attendees: 60, ...at(12, 3, 3),
      description: 'A relaxed sunrise 5K along the shoreline, then coffee and fruit on the sand.\n\nAll paces welcome.' },
    { ...base, id: 'ideas-that-move-us', title: 'Ideas That Move Us', category: 'Community', location: 'Ngong Road, Nairobi', price: 800, max_attendees: 120, ...at(15, 15, 3),
      description: 'Short talks from local founders, artists and organisers, followed by open conversation.' },
    { ...base, id: 'kilifi-sundown-sessions', title: 'Kilifi Sundown Sessions', category: 'Music', location: 'Kilifi Creek', price: 1000, max_attendees: 150, ...at(19, 14, 5),
      description: 'Acoustic sets by the creek as the sun goes down.' },
    { ...base, id: 'print-and-paper-weekend', title: 'Print & Paper Weekend', category: 'Art & culture', location: 'Kilimani, Nairobi', price: 600, max_attendees: 40, ...at(22, 6, 7),
      description: 'Hands-on zine making and risograph printing workshops, all materials provided.' },
    { ...base, id: 'ngong-hills-sunrise-hike', title: 'Ngong Hills Sunrise Hike', category: 'Outdoors', location: 'Ngong Hills', price: 700, max_attendees: 45, ...at(26, 2, 5),
      description: 'A guided ridge walk timed for first light. Bring water and a warm layer.' },
    { ...base, id: 'neighbourhood-cookout', title: 'Neighbourhood Clean-Up & Cookout', category: 'Community', location: 'Kileleshwa, Nairobi', price: 0, max_attendees: null, ...at(29, 7, 5),
      description: 'Tidy the block in the morning, share a grill in the afternoon.' },
    { ...base, id: 'founders-breakfast', title: 'Founders’ Breakfast', category: 'Business & Networking', location: 'Westlands, Nairobi', price: 1500, max_attendees: 40, ...at(11, 5, 2),
      description: 'Eight tables, eight founders, one hour of honest conversation about what is working. Breakfast included.' },
    { ...base, id: 'old-town-street-food-walk', title: 'Old Town Street Food Walk', category: 'Food & Lifestyle', location: 'Old Town, Mombasa', price: 1800, max_attendees: 18, ...at(13, 6, 3),
      description: 'A guided walk through the lanes of Old Town with six tastings along the way.' },
    { ...base, id: 'phone-photography-basics', title: 'Phone Photography Basics', category: 'Workshops & Education', location: 'Kilimani, Nairobi', price: 2500, max_attendees: 25, ...at(16, 6, 4),
      description: 'Light, framing and editing, using only the phone in your pocket. Bring it charged.' },
    { ...base, id: 'rooftop-sundowner', title: 'Rooftop Sundowner', category: 'Nightlife', location: 'Upper Hill, Nairobi', price: 1500, max_attendees: 200, ...at(17, 16, 6),
      description: 'House music, city lights and a long bar. Doors at 7 pm.' },
    // Two events that have already happened, so the host page has a "Past events" list to show (demo mode only).
    { ...base, id: 'lakeside-poetry-evening', title: 'Lakeside Poetry Evening', category: 'Art & culture', location: 'Naivasha', price: 0, max_attendees: null, ...at(-18, 14, 3),
      description: 'An open-mic evening by the lake: bring a poem, or just come and listen.' },
    { ...base, id: 'sunday-bread-class', title: 'Sunday Bread Class', category: 'Workshops & Education', location: 'Lavington, Nairobi', price: 1200, max_attendees: 16, ...at(-9, 6, 3),
      description: 'A relaxed morning of kneading, shaping and baking a loaf to take home.' },
  ];
  // When each was put on the site, so "Newly added" has something real to show: two are fresh, the rest are older.
  const daysAgo = [2, 41, 33, 28, 4, 24, 19, 52, 22, 16, 30, 45, 60, 50];
  return events.map((e, i) => ({ ...e, created_at: new Date(now.getTime() - daysAgo[i] * DAY).toISOString() }));
}
