import { Ratelimit } from "@upstash/ratelimit"
import { Redis } from "@upstash/redis"

const noopLimiter = { limit: async () => ({ success: true }) } as unknown as Ratelimit

function makeRedis() {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  return new Redis({ url, token })
}

const redis = makeRedis()

export const authRatelimit = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(5, "60s"), analytics: true })
  : noopLimiter

export const giftCardRatelimit = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "60s"), analytics: true })
  : noopLimiter

// Unauthenticated endpoints that mint Stripe PaymentIntents. Tighter than the
// balance checker on purpose: a real buyer creates one intent per checkout
// (a couple more if they retry), while an unthrottled create-intent endpoint
// is a card-testing surface. Added 2026-09-11 - /api/gift-cards/payment-intent
// had no limiter at all.
// Booking funnel events (/api/funnel). A real visitor sends at most five per
// visit; this only stops someone filling the table from a script.
export const funnelRatelimit = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "60s"), analytics: true })
  : noopLimiter

export const checkoutRatelimit = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(8, "300s"), analytics: true })
  : noopLimiter

// Public event request form (/api/events/request, 2026-12-04). A real customer
// sends one, maybe two; this only stops a script from flooding Jerrod's phone.
export const eventRequestRatelimit = redis
  ? new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(3, "600s"), analytics: true })
  : noopLimiter
