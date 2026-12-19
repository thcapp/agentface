interface Bucket {
	tokens: number;
	last: number;
}

/**
 * Token bucket rate limiter.
 * Supports both keyed (IP-based for HTTP) and object-keyed (WebSocket connections).
 */
export class RateLimiter {
	private limit: number;
	private ipBuckets = new Map<string, Bucket>();
	private wsBuckets = new WeakMap<object, Bucket>();
	private lastSweep = 0;

	constructor(limitPerSecond: number) {
		this.limit = limitPerSecond;
	}

	/** Callers currently tracked by address. */
	get size(): number {
		return this.ipBuckets.size;
	}

	/** Check and consume a token. Returns true if allowed. */
	checkIp(ip: string, now = Date.now()): boolean {
		this.sweep(now);
		let bucket = this.ipBuckets.get(ip);
		if (!bucket) {
			bucket = { tokens: this.limit, last: now };
			this.ipBuckets.set(ip, bucket);
		}
		return this.consume(bucket, now);
	}

	/** Check and consume a token for a WebSocket connection. */
	checkWs(ws: object): boolean {
		const now = Date.now();
		let bucket = this.wsBuckets.get(ws);
		if (!bucket) {
			bucket = { tokens: this.limit, last: now };
			this.wsBuckets.set(ws, bucket);
		}
		return this.consume(bucket, now);
	}

	// A bucket left alone for a minute is full again, so forgetting it changes nothing.
	private sweep(now: number) {
		if (now - this.lastSweep < 60_000) return;
		this.lastSweep = now;
		for (const [ip, bucket] of this.ipBuckets) if (now - bucket.last >= 60_000) this.ipBuckets.delete(ip);
	}

	private consume(bucket: Bucket, now: number): boolean {
		const elapsed = (now - bucket.last) / 1000;
		bucket.tokens = Math.min(this.limit, bucket.tokens + elapsed * this.limit);
		bucket.last = now;
		if (bucket.tokens < 1) return false;
		bucket.tokens -= 1;
		return true;
	}
}
