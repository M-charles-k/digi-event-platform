import QRCode from 'qrcode';

/**
 * The picture of a ticket's booking code. It is always black on white with a quiet border, whatever theme the
 * site is in, because phone cameras read that most reliably. The code inside is exactly what the door types in.
 */
export function ticketSvg(code) {
  return QRCode.toString(code, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    color: { dark: '#000000', light: '#ffffff' },
  });
}
