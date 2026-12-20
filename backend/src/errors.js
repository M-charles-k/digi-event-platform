/** An error that is safe to show to the person using the site. */
export class HttpError extends Error {
  constructor(status, message, code = 'error', fields) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (fields) this.fields = fields;
  }
}

export const notFound = (what = 'That') => new HttpError(404, `${what} could not be found.`, 'not_found');
export const forbidden = (message = "You don't have access to that.") => new HttpError(403, message, 'forbidden');
export const unauthorized = (message = 'Please sign in first.') => new HttpError(401, message, 'unauthorized');
export const paymentRequired = () =>
  new HttpError(409, 'This event needs payment. Use the pay button on the event page.', 'payment_required');
