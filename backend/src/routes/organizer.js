import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { HttpError } from '../errors.js';
import { requireAuth } from '../middleware/session.js';
import { fileStem, toCsv } from '../csv.js';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, imageAllowed, sniffImage } from '../images.js';
import { cancelEventInput, eventInput, hostProfileInput, idParam, parse, referenceParam, staffInviteInput, payoutRequestInput, refundRecordInput } from '../validation.js';

const futureStart = (iso) => {
  const message = 'Choose a start time in the future.';
  if (new Date(iso).getTime() <= Date.now()) throw new HttpError(400, message, 'validation_error', { start_date: message });
};

/**
 * Everything a host does: dashboard numbers, creating and editing events, photos, attendees,
 * CSV export and the door team. Each store method also checks that the caller hosts the event
 * (the Supabase store does so again inside the database), so a guessed id never opens someone else's event.
 */
export function organizerRouter(store, config = {}, notifier = null) {
  const r = Router();
  // Photos must be uploaded here, live in this project's storage, or come from a host listed in IMAGE_HOSTS.
  // A link that was already saved is left alone so an old event can still be edited.
  const photoOk = (field, url, stored) => {
    if (!url || url === stored || imageAllowed(url, config)) return;
    const message = 'Upload the photo here instead. That link comes from a site that isn’t allowed.';
    throw new HttpError(400, message, 'validation_error', { [field]: message });
  };
  const o = store.organizer;
  r.use(requireAuth);

  r.get('/summary', async (req, res) => {
    res.json(await o.summary(req.ctx));
  });

  const payoutsEnabled = Boolean(config.finance?.payoutsEnabled && store.kind === 'supabase' && config.finance?.secret?.length >= 32);
  r.get('/finance', async (req, res) => {
    res.json({ finance: await o.financialSummary(req.ctx, config.finance?.commissionBps ?? 0), payouts_enabled: payoutsEnabled });
  });

  const payoutLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 3, standardHeaders: 'draft-7', legacyHeaders: false, message: { detail: 'You have made several payout requests. Please try again later.', code: 'rate_limited' } });
  r.post('/payouts', payoutLimiter, async (req, res) => {
    if (!payoutsEnabled) throw new HttpError(503, 'Payout requests are temporarily unavailable while Digi completes its settlement setup.', 'payouts_disabled');
    const input = parse(payoutRequestInput, req.body);
    const digits = input.destination.replace(/^\+/, '').replace(/^0/, '254');
    const destination = digits.startsWith('254') ? `+${digits}` : `+${digits}`;
    const payout = await o.requestPayout(req.ctx, { amount_subunits: Math.round(input.amount * 100), method: input.method, destination, commissionBps: config.finance?.commissionBps ?? 0 });
    res.status(201).json({ payout });
  });

  r.get('/events', async (req, res) => {
    res.json({ events: (await o.summary(req.ctx)).events });
  });

  // The host's public profile (name, picture, description, links). Saving it again replaces it.
  r.get('/profile', async (req, res) => {
    res.json({ profile: await store.hosts.mine(req.ctx) });
  });

  r.put('/profile', async (req, res) => {
    const input = parse(hostProfileInput, req.body);
    const stored = await store.hosts.mine(req.ctx);
    photoOk('logo_url', input.logo_url, stored?.logo_url);
    photoOk('cover_url', input.cover_url, stored?.cover_url);
    res.json({ profile: await store.hosts.save(req.ctx, input) });
  });

  r.delete('/profile', async (req, res) => {
    await store.hosts.remove(req.ctx);
    res.status(204).end();
  });

  r.post('/events', async (req, res) => {
    const input = parse(eventInput, req.body);
    futureStart(input.start_date);
    photoOk('image_url', input.image_url, null);
    const event = await o.create(req.ctx, input);
    notifier?.dispatch(req.ctx); // followers who asked for push are told in the background
    res.status(201).json({ event });
  });

  r.get('/events/:id', async (req, res) => {
    res.json({ event: await o.get(req.ctx, parse(idParam, req.params.id)) });
  });

  r.put('/events/:id', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const input = parse(eventInput, req.body);
    // A start in the past is only a problem if the host is moving the start there.
    const current = await o.get(req.ctx, id);
    photoOk('image_url', input.image_url, current.image_url);
    if (new Date(input.start_date).getTime() !== new Date(current.start_date).getTime()) futureStart(input.start_date);
    const event = await o.update(req.ctx, id, input);
    notifier?.dispatch(req.ctx); // a moved date, time or place is pushed to the people holding tickets
    res.json({ event });
  });

  // Cancel the event: every ticket is cancelled and its holder told, paid tickets go on the refund list. The event page stays, marked cancelled.
  r.post('/events/:id/cancel', async (req, res) => {
    const { reason } = parse(cancelEventInput, req.body);
    const result = await o.cancel(req.ctx, parse(idParam, req.params.id), reason);
    notifier?.dispatch(req.ctx);
    res.json(result);
  });

  r.delete('/events/:id', async (req, res) => {
    await o.remove(req.ctx, parse(idParam, req.params.id));
    res.status(204).end();
  });

  r.get('/events/:id/attendees', async (req, res) => {
    res.json({ attendees: await o.attendees(req.ctx, parse(idParam, req.params.id)) });
  });

  // A privacy-conscious event performance report: aggregate sales and attendance only.
  // The store methods independently enforce event ownership before returning either dataset.
  const eventReport = async (ctx, id) => {
    const [event, attendees] = await Promise.all([o.get(ctx, id), o.attendees(ctx, id)]);
    const daily = new Map();
    let tickets = 0, checkedIn = 0, revenue = 0;
    for (const attendee of attendees) {
      const count = Number(attendee.number_of_attendees || 0);
      const amount = Number(attendee.total_price || 0);
      tickets += count;
      revenue += amount;
      if (attendee.checked_in_at) checkedIn += count;
      const day = String(attendee.booking_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const row = daily.get(day) || { day, bookings: 0, tickets: 0, revenue: 0 };
      row.bookings += 1; row.tickets += count; row.revenue += amount;
      daily.set(day, row);
    }
    return {
      event: { id: event.id, title: event.title, start_date: event.start_date, end_date: event.end_date, location: event.location, cancelled: event.cancelled },
      totals: { bookings: attendees.length, tickets_sold: tickets, revenue: Number(revenue.toFixed(2)), checked_in: checkedIn, attendance_rate: tickets ? Number((checkedIn / tickets * 100).toFixed(1)) : 0 },
      sales_by_day: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)),
    };
  };

  r.get('/events/:id/analytics', async (req, res) => {
    res.json({ report: await eventReport(req.ctx, parse(idParam, req.params.id)) });
  });

  r.get('/events/:id/analytics.csv', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const report = await eventReport(req.ctx, id);
    const rows = [
      ...Object.entries({
        'Event': report.event.title,
        'Start date': report.event.start_date,
        'End date': report.event.end_date,
        'Location': report.event.location || '',
        'Bookings': report.totals.bookings,
        'Tickets sold': report.totals.tickets_sold,
        'Revenue (KSh)': report.totals.revenue,
        'Tickets checked in': report.totals.checked_in,
        'Attendance rate (%)': report.totals.attendance_rate,
      }).map(([metric, value]) => ({ section: 'Summary', metric, value, day: '' })),
      ...report.sales_by_day.map((row) => ({ section: 'Daily sales', metric: `${row.bookings} bookings · ${row.tickets} tickets`, value: row.revenue, day: row.day })),
    ];
    const csv = toCsv([
      { header: 'Section', value: (row) => row.section },
      { header: 'Metric', value: (row) => row.metric },
      { header: 'Value', value: (row) => row.value },
      { header: 'Day', value: (row) => row.day },
    ], rows);
    res.set('Content-Type', 'text/csv; charset=utf-8')
      .set('Content-Disposition', `attachment; filename=\"${fileStem(report.event.title)}-performance.csv\"`)
      .set('Cache-Control', 'no-store')
      .send(csv);
  });

  r.get('/events/:id/attendees.csv', async (req, res) => {
    const id = parse(idParam, req.params.id);
    const [event, attendees] = await Promise.all([o.get(req.ctx, id), o.attendees(req.ctx, id)]);
    const csv = toCsv(
      [
        { header: 'Booking code', value: (a) => a.code },
        { header: 'First name', value: (a) => a.first_name },
        { header: 'Last name', value: (a) => a.last_name },
        { header: 'Email', value: (a) => a.email },
        { header: 'Tickets', value: (a) => a.number_of_attendees },
        { header: 'Paid (KSh)', value: (a) => a.total_price },
        { header: 'Booked on', value: (a) => a.booking_date },
        { header: 'Checked in at', value: (a) => a.checked_in_at ?? '' },
      ],
      attendees,
    );
    res
      .set('Content-Type', 'text/csv; charset=utf-8')
      .set('Content-Disposition', `attachment; filename="${fileStem(event.title)}-attendees.csv"`)
      .set('Cache-Control', 'no-store')
      .send(csv);
  });

  // Money that has to go back to guests (they cancelled a paid ticket, or paid after the seats were gone).
  r.get('/events/:id/refunds', async (req, res) => {
    res.json({ refunds: await o.refunds(req.ctx, parse(idParam, req.params.id)) });
  });

  r.get('/events/:id/refund-history', async (req, res) => {
    res.json({ refunds: await o.refundHistory(req.ctx, parse(idParam, req.params.id)) });
  });

  r.post('/events/:id/refunds/:reference/refunded', async (req, res) => {
    const details = parse(refundRecordInput, req.body);
    await o.markRefunded(req.ctx, parse(idParam, req.params.id), parse(referenceParam, req.params.reference), details);
    notifier?.dispatch(req.ctx);
    res.status(204).end();
  });

  // Door staff. Checking people in happens on /api/door, which the host and staff share.
  r.get('/events/:id/staff', async (req, res) => {
    res.json(await o.listStaff(req.ctx, parse(idParam, req.params.id)));
  });

  r.post('/events/:id/staff/invites', async (req, res) => {
    const id = parse(idParam, req.params.id);
    res.status(201).json(await o.inviteStaff(req.ctx, id, parse(staffInviteInput, req.body)));
  });

  r.delete('/events/:id/staff/invites/:inviteId', async (req, res) => {
    await o.revokeStaffInvite(req.ctx, parse(idParam, req.params.id), parse(idParam, req.params.inviteId));
    res.status(204).end();
  });

  r.delete('/events/:id/staff/:userId', async (req, res) => {
    await o.removeStaff(req.ctx, parse(idParam, req.params.id), parse(idParam, req.params.userId));
    res.status(204).end();
  });

  // The photo is sent as the raw request body (Content-Type image/jpeg, image/png or image/webp).
  const uploadLimiter = rateLimit({
    windowMs: 10 * 60_000,
    limit: 40,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { detail: 'That’s a lot of uploads. Please wait a few minutes and try again.', code: 'rate_limited' },
  });

  r.post('/images', uploadLimiter, express.raw({ type: IMAGE_TYPES, limit: MAX_IMAGE_BYTES }), async (req, res) => {
    const found = Buffer.isBuffer(req.body) ? sniffImage(req.body) : null;
    if (!found) throw new HttpError(415, 'Choose a JPG, PNG or WebP photo.', 'unsupported_image');
    res.status(201).json(await o.uploadImage(req.ctx, { buffer: req.body, type: found.type, ext: found.ext }));
  });

  return r;
}
