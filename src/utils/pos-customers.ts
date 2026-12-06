import type { Customer, PosLedger } from '../types/pos';

const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

/**
 * Put the store's real customers (GET /pos/customers) into the POS ledger.
 * Server customers win; a customer added at the till and not saved yet stays
 * unless the server already has someone with that name.
 */
export function withServerCustomers<T extends { pos?: PosLedger }>(previous: T, serverCustomers: readonly Customer[]): T {
  const ledger: PosLedger = previous.pos ?? { customers: [], sales: [], debts: [] };
  const serverNames = new Set(serverCustomers.map(customer => nameKey(customer.name)));
  const serverIds = new Set(serverCustomers.map(customer => customer.id));
  const localOnly = ledger.customers.filter(customer => !serverIds.has(customer.id) && !serverNames.has(nameKey(customer.name)));
  return { ...previous, pos: { ...ledger, customers: [...serverCustomers.map(customer => ({ ...customer })), ...localOnly] } };
}
