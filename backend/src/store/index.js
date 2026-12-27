import { createMemoryStore } from './memory.js';
import { createSupabaseStore } from './supabase.js';

export function createStore(config) {
  if (config.store === 'supabase') {
    if (!config.supabase.url || !config.supabase.key) {
      throw new Error('STORE=supabase needs SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.');
    }
    return createSupabaseStore({ ...config.supabase, paymentsSecret: config.payments.mode === 'off' ? '' : config.payments.dbSecret, financeSecret: config.finance?.secret ?? '', commissionBps: config.finance?.commissionBps ?? 0 });
  }
  // Demo mode: sample events plus a demo host, so the organizer area can be tried without a database.
  // The demo host has a published password, so it is not created in production unless DEMO_MODE=1.
  return createMemoryStore({ demo: config.demo, paymentsEnabled: config.payments.mode !== 'off' });
}
