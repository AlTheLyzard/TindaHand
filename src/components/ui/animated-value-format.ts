/** Format values for Reanimated's UI-thread text renderer. */
export function formatAnimatedValue(value: number, format: 'peso' | 'percent' | 'integer', compactPeso = false) {
  'worklet';
  if (format === 'integer') return String(Math.max(0, Math.round(value)));
  if (format === 'percent') {
    const hundredths = Math.max(0, Math.round(value));
    return `${hundredths === 0 || hundredths === 10000 ? hundredths / 100 : (hundredths / 100).toFixed(2)}%`;
  }
  const centavos = Math.max(0, Math.round(value));
  const whole = Math.floor(centavos / 100).toString();
  let grouped = '';
  for (let index = 0; index < whole.length; index += 1) {
    if (index > 0 && (whole.length - index) % 3 === 0) grouped += ',';
    grouped += whole[index];
  }
  const cents = centavos % 100;
  return `₱${grouped}${compactPeso && cents === 0 ? '' : `.${String(cents).padStart(2, '0')}`}`;
}
