// Restrict only supervisor planner/reviewer calls to selected router adapters.
// This does not constrain SDK workers, verification commands or OS network.
import { GatewayRouter } from '../brain/router.js';
export function restrictSupervisorProviders(router, allowed) {
  if (!(router instanceof GatewayRouter)) throw new TypeError('provider restriction requires a GatewayRouter');
  if (!Array.isArray(allowed) || allowed.length < 1 || allowed.length > 20 || allowed.some(x => typeof x !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(x)) || new Set(allowed).size !== allowed.length) throw new TypeError('invalid supervisor provider grant');
  const gateways = new Map();
  for (const name of allowed) {
    if (!router.gateways.has(name) || typeof router.gateways.get(name)?.chat !== 'function') throw new Error('supervisor provider grant is unavailable');
    gateways.set(name, router.gateways.get(name));
  }
  // New router owns its allowed map and has no automatic offline fallback.
  // Copy numeric budgets, not dynamic global state or other gateways.
  return new GatewayRouter(gateways, { gatewayOrder: [...allowed], failureThreshold: router.failureThreshold, cooldownMs: router.cooldownMs, maxRoundTrips: router.maxRoundTrips, offlineFallback: null });
}
