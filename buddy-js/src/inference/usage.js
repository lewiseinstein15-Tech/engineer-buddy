// usage.js — per-provider request/token accounting and quota gates.
//
// The tracker records only what it can observe locally: requests, reported
// tokens, errors, and Retry-After windows. It never invents a provider's
// remaining quota. A documented limit is a ceiling, not a guarantee; when a
// provider reports 429 the router parks it regardless of the local count.

import { paths, readJson, writeJsonAtomic } from './secrets.js';
import { STATUS } from './catalog.js';

function isoMinute(at) {
  return new Date(at).toISOString().slice(0, 16);
}
function isoHour(at) {
  return new Date(at).toISOString().slice(0, 13);
}
function isoDay(at) {
  return new Date(at).toISOString().slice(0, 10);
}
function isoMonth(at) {
  return new Date(at).toISOString().slice(0, 7);
}

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 ? x : 0;
}

export class UsageTracker {
  constructor({ root = process.cwd(), now = () => Date.now(), persist = true } = {}) {
    this.root = root;
    this.now = now;
    this.persist = persist;
    this.state = readJson(paths.usage(root), { providers: {} }) || { providers: {} };
    if (!this.state.providers || typeof this.state.providers !== 'object') this.state.providers = {};
  }

  _entry(provider) {
    if (!this.state.providers[provider]) {
      this.state.providers[provider] = {
        minute: '',
        minuteRequests: 0,
        minuteTokens: 0,
        hour: '',
        hourRequests: 0,
        day: '',
        dayRequests: 0,
        dayTokens: 0,
        month: '',
        monthCalls: 0,
      };
    }
    return this.state.providers[provider];
  }

  _roll(entry, at) {
    const minute = isoMinute(at);
    const hour = isoHour(at);
    const day = isoDay(at);
    const month = isoMonth(at);
    if (entry.minute !== minute) {
      entry.minute = minute;
      entry.minuteRequests = 0;
      entry.minuteTokens = 0;
    }
    if (entry.hour !== hour) {
      entry.hour = hour;
      entry.hourRequests = 0;
    }
    if (entry.day !== day) {
      entry.day = day;
      entry.dayRequests = 0;
      entry.dayTokens = 0;
    }
    if (entry.month !== month) {
      entry.month = month;
      entry.monthCalls = 0;
    }
  }

  /** Record one successful (or attempted) request. */
  record(provider, { tokens = 0, at = this.now(), model = null, ok = true } = {}) {
    const e = this._entry(provider);
    this._roll(e, at);
    e.minuteRequests += 1;
    e.minuteTokens += n(tokens);
    e.hourRequests += 1;
    e.dayRequests += 1;
    e.dayTokens += n(tokens);
    e.monthCalls += 1;
    if (ok) {
      e.lastSuccessAt = new Date(at).toISOString();
      if (model) e.lastModel = model;
    }
    e.lastUsedAt = new Date(at).toISOString();
    this.save();
    return e;
  }

  noteFailure(provider, { error = '', code = '', at = this.now(), retryAfterMs = null, auth = false } = {}) {
    const e = this._entry(provider);
    e.lastError = String(error || '').slice(0, 300);
    e.lastErrorCode = String(code || '');
    e.lastErrorAt = new Date(at).toISOString();
    if (retryAfterMs && Number(retryAfterMs) > 0) e.rateLimitedUntil = at + Number(retryAfterMs);
    if (auth) e.authFailedAt = at;
    this.save();
    return e;
  }

  noteRateLimit(provider, retryAfterMs, { at = this.now(), error = '' } = {}) {
    return this.noteFailure(provider, { error, code: 'RATE_LIMITED', at, retryAfterMs });
  }

  noteAuthFailure(provider, { at = this.now(), error = '' } = {}) {
    return this.noteFailure(provider, { error, code: 'AUTH_REQUIRED', at, auth: true });
  }

  noteSuccess(provider, { tokens = 0, at = this.now(), model = null } = {}) {
    const e = this._entry(provider);
    this._roll(e, at);
    e.lastSuccessAt = new Date(at).toISOString();
    e.lastError = '';
    e.lastErrorCode = '';
    e.authFailedAt = 0;
    e.rateLimitedUntil = 0;
    e.lastProbeOk = true;
    if (model) e.lastModel = model;
    if (tokens) e.lastTokens = n(tokens);
    this.save();
    return e;
  }

  noteProbe(provider, { ok, error = '', at = this.now(), model = null } = {}) {
    const e = this._entry(provider);
    e.lastCheckAt = new Date(at).toISOString();
    e.lastProbeOk = Boolean(ok);
    if (ok) {
      e.lastSuccessAt = new Date(at).toISOString();
      e.lastError = '';
      e.lastErrorCode = '';
      e.authFailedAt = 0;
      e.rateLimitedUntil = 0;
      if (model) e.lastModel = model;
    } else {
      e.lastError = String(error || '').slice(0, 300);
      e.lastProbeError = e.lastError;
    }
    this.save();
    return e;
  }

  /** True when every local quota ceiling still has room. */
  canAttempt(provider, quota = {}, at = this.now()) {
    const e = this._entry(provider);
    this._roll(e, at);
    if (e.rateLimitedUntil && at < e.rateLimitedUntil) return false;
    if (quota.rpm && e.minuteRequests >= quota.rpm) return false;
    if (quota.rph && e.hourRequests >= quota.rph) return false;
    if (quota.rpd && e.dayRequests >= quota.rpd) return false;
    if (quota.tpm && e.minuteTokens >= quota.tpm) return false;
    if (quota.tpd && e.dayTokens >= quota.tpd) return false;
    if (quota.monthlyCalls && e.monthCalls >= quota.monthlyCalls) return false;
    return true;
  }

  /** Why canAttempt returned false, for the router's honest skip line. */
  exhaustedReason(provider, quota = {}, at = this.now()) {
    const e = this._entry(provider);
    this._roll(e, at);
    if (e.rateLimitedUntil && at < e.rateLimitedUntil) {
      return `rate limited for ~${Math.max(1, Math.ceil((e.rateLimitedUntil - at) / 1000))}s`;
    }
    if (quota.rpm && e.minuteRequests >= quota.rpm) return `local rpm quota reached (${e.minuteRequests}/${quota.rpm})`;
    if (quota.rph && e.hourRequests >= quota.rph) return `local hourly quota reached (${e.hourRequests}/${quota.rph})`;
    if (quota.rpd && e.dayRequests >= quota.rpd) return `local daily request quota reached (${e.dayRequests}/${quota.rpd})`;
    if (quota.tpm && e.minuteTokens >= quota.tpm) return `local TPM quota reached (${e.minuteTokens}/${quota.tpm})`;
    if (quota.tpd && e.dayTokens >= quota.tpd) return `local daily token quota reached (${e.dayTokens}/${quota.tpd})`;
    if (quota.monthlyCalls && e.monthCalls >= quota.monthlyCalls) return `local monthly call quota reached (${e.monthCalls}/${quota.monthlyCalls})`;
    return null;
  }

  /**
   * One provider's local budget for a doctor/dashboard row. This is what Buddy
   * has OBSERVED, never a claim about the provider's server-side balance:
   * documented ceilings are local floors, and a 429 parks the row regardless.
   */
  budget(provider, quota = {}, at = this.now()) {
    const e = this._entry(provider);
    this._roll(e, at);
    const rateLimitedForSecs = e.rateLimitedUntil && at < e.rateLimitedUntil
      ? Math.max(1, Math.ceil((e.rateLimitedUntil - at) / 1000))
      : 0;
    return {
      provider,
      quota: { ...quota },
      used: {
        rpm: e.minuteRequests,
        rph: e.hourRequests,
        rpd: e.dayRequests,
        tpm: e.minuteTokens,
        tpd: e.dayTokens,
        monthlyCalls: e.monthCalls,
      },
      remaining: this.remaining(provider, quota, at),
      exhausted: !this.canAttempt(provider, quota, at),
      reason: this.exhaustedReason(provider, quota, at),
      rateLimitedForSecs,
      lastError: e.lastError || '',
      lastErrorCode: e.lastErrorCode || '',
      lastErrorAt: e.lastErrorAt || '',
      lastUsedAt: e.lastUsedAt || '',
      lastSuccessAt: e.lastSuccessAt || '',
      lastModel: e.lastModel || '',
    };
  }

  /** Remaining local budget. null means "not tracked / no documented limit". */
  remaining(provider, quota = {}, at = this.now()) {
    const e = this._entry(provider);
    this._roll(e, at);
    const out = {};
    if (quota.rpm) out.rpm = Math.max(0, quota.rpm - e.minuteRequests);
    if (quota.rph) out.rph = Math.max(0, quota.rph - e.hourRequests);
    if (quota.rpd) out.rpd = Math.max(0, quota.rpd - e.dayRequests);
    if (quota.tpm) out.tpm = Math.max(0, quota.tpm - e.minuteTokens);
    if (quota.tpd) out.tpd = Math.max(0, quota.tpd - e.dayTokens);
    if (quota.monthlyCalls) out.monthlyCalls = Math.max(0, quota.monthlyCalls - e.monthCalls);
    return Object.keys(out).length ? out : null;
  }

  status(provider, { quota = {}, auth = {}, circuitOpen = false, discontinued = false, restricted = false, unverified = false, at = this.now() } = {}) {
    if (discontinued) return STATUS.DISCONTINUED;
    if (restricted) return STATUS.RESTRICTED;
    if (unverified) return STATUS.UNVERIFIED;
    if (auth.required && !auth.present) return STATUS.REQUIRES_API_KEY;
    const e = this._entry(provider);
    this._roll(e, at);
    if (e.rateLimitedUntil && at < e.rateLimitedUntil) return STATUS.RATE_LIMITED;
    if (e.authFailedAt && at - e.authFailedAt < 5 * 60 * 1000) return STATUS.AUTHENTICATION_REQUIRED;
    if (circuitOpen) return STATUS.TEMPORARILY_UNAVAILABLE;
    if (!this.canAttempt(provider, quota, at)) return STATUS.RATE_LIMITED;
    if (e.lastProbeOk === false && e.lastCheckAt) {
      const checked = Date.parse(e.lastCheckAt);
      if (Number.isFinite(checked) && at - checked < 10 * 60 * 1000) return STATUS.TEMPORARILY_UNAVAILABLE;
    }
    return STATUS.AVAILABLE;
  }

  snapshot(provider) {
    return provider ? this._entry(provider) : this.state.providers;
  }

  save() {
    if (!this.persist) return false;
    return writeJsonAtomic(paths.usage(this.root), this.state, { mode: 0o600 });
  }
}
