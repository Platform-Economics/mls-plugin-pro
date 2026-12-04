export type MemberContact = { channel: 'email' | 'sms'; value: string };

/** Accept a single contact field; local ten-digit numbers use the US country code. */
export function normalizeContact(raw: string): MemberContact | null {
  const value = raw.trim();
  if (!value || value.length > 254) return null;
  if (value.includes('@')) {
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)
      ? { channel: 'email', value: value.toLowerCase() } : null;
  }
  if (!/^[+()\d.\-\s]+$/.test(value) || (value.includes('+') && !value.startsWith('+')) || (value.match(/\+/g)?.length ?? 0) > 1) return null;
  const digits = value.replace(/\D/g, '');
  const phone = value.startsWith('+') ? `+${digits}` : digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : '';
  return /^\+[1-9]\d{7,14}$/.test(phone) ? { channel: 'sms', value: phone } : null;
}

export function maskContact(contact: MemberContact): string {
  if (contact.channel === 'sms') return `••• ••• ${contact.value.slice(-4)}`;
  const [local, domain] = contact.value.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}
