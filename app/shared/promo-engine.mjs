// DishMesh promo engine — deterministic implementation of R1–R18 (MEITUAN-DISTILL §2).
// Pure functions, no I/O, no LLM. Money in integer cents.
// Canonical bases (audit-2026-12-03 §3):
//   goods        = sum of item prices (discount/member price applied first, R2/R17)
//   pack         = packing fees (R11), part of the min-order / coupon threshold base
//   base         = goods + pack
//   base_promo   = base minus excluded-from-promo items (R2)
//   R3 tiers are judged on BASE_PROMO (MEITUAN-DISTILL §2 R2/R3 + R11: the
//   threshold base is goods + pack minus promo-excluded items; packing counts).
//   This supersedes audit-2026-12-03 §3, which had bent R3 to a goods basis to
//   match the design mock's hand-written $31.50 total — that total was itself
//   an arithmetic slip (the mock's own lines sum to $27.50).
//   R1 min-order and R6 platform-coupon thresholds are judged on BASE.
//   R10 free-delivery threshold is judged on GOODS.

export const fmt = (cents) => `$${(cents / 100).toFixed(2)}`;

// --- R12 coupon validation -------------------------------------------------
// Returns null if usable, else a reason code.
export function validateCoupon(coupon, ctx) {
  const { base, base_promo, goods, now, merchantId } = ctx;
  if (coupon.valid_until && now > new Date(coupon.valid_until).getTime()) return 'EXPIRED';
  if (coupon.merchants && !coupon.merchants.includes(merchantId)) return 'MERCHANT_NOT_PARTICIPATING';
  if (coupon.channel && coupon.channel !== 'delivery') return 'CHANNEL_MISMATCH';
  const basis = coupon.threshold_basis === 'goods' ? goods : coupon.threshold_basis === 'base_promo' ? base_promo : base;
  if (coupon.threshold_cents != null && basis < coupon.threshold_cents) return 'BELOW_THRESHOLD';
  if (coupon.excluded_item_ids && ctx.cartItemIds.some((id) => coupon.excluded_item_ids.includes(id))) return 'EXCLUDED_ITEMS';
  return null;
}

// --- main evaluation -------------------------------------------------------
export function evaluate({ cart, restaurant, wallet, now = Date.now() }) {
  // cart: { items: [{ id, qty }], is_first_order_at_merchant: bool, is_member: bool }
  // restaurant: full restaurant record (menu, tiers, coupons, relief, gift, allowance)
  // wallet: { platform_coupons: [...] } — platform layer coupons held by the user
  const menu = new Map(restaurant.menu.map((m) => [m.id, m]));
  const lines = []; // { label, cents, rule }
  const rejected = []; // { coupon_id, reason }
  const applied = [];

  // ---- item pricing: R2 discount price first, R17 member price takes the lower ----
  let goods = 0;
  let excludedGoods = 0; // goods value of items flagged not participating in promos (R2)
  const cartItemIds = [];
  for (const { id, qty } of cart.items) {
    const item = menu.get(id);
    if (!item) throw new Error(`unknown menu item ${id}`);
    if (!item.available) throw new Error(`item ${id} is sold out`);
    cartItemIds.push(id);
    let unit = item.price_cents;
    if (item.discount_price_cents != null) unit = Math.min(unit, item.discount_price_cents);
    if (cart.is_member && item.member_price_cents != null) unit = Math.min(unit, item.member_price_cents);
    const amount = unit * qty;
    goods += amount;
    if (item.excluded_from_promo) excludedGoods += amount;
  }
  const pack = cart.items.reduce((s, { id, qty }) => s + (menu.get(id).packing_cents || 0) * qty, 0);
  const base = goods + pack;
  const base_promo = base - excludedGoods;

  // ---- R1 min order (base) ----
  if (base < restaurant.min_order_cents) {
    return {
      blocked: true, reason: 'BELOW_MIN_ORDER', rule: 'R1',
      gap_cents: restaurant.min_order_cents - base, goods, pack, base, base_promo,
    };
  }

  // ---- R3 tiers (base_promo basis, MEITUAN-DISTILL R3) — top tier only ----
  const tier = [...(restaurant.tiers || [])]
    .filter((t) => base_promo >= t.threshold_cents)
    .sort((a, b) => b.discount_cents - a.discount_cents)[0] || null;
  const tierDiscount = tier ? tier.discount_cents : 0;

  // ---- R4 merchant coupons: at most one ----
  const ctx = { base, base_promo, goods, now, merchantId: restaurant.id, cartItemIds };
  const validMerchantCoupons = (restaurant.coupons || []).map((c) => ({
    coupon: c, reason: validateCoupon(c, ctx),
  }));
  for (const { coupon, reason } of validMerchantCoupons) {
    if (reason) rejected.push({ coupon_id: coupon.id, reason, rule: 'R4' });
  }
  const usableMerchant = validMerchantCoupons.filter((v) => !v.reason).map((v) => v.coupon);

  // ---- R5 new-guest credit ----
  const newGuest = cart.is_first_order_at_merchant && restaurant.new_guest_credit_cents
    ? restaurant.new_guest_credit_cents : 0;

  // ---- platform layer: R6/R8/R9, at most one, R7 mutual-exclusion groups ----
  const validPlatform = (wallet.platform_coupons || []).map((c) => {
    const coupon = { ...c };
    // R9 inflation: same coupon is worth more at this merchant
    if (coupon.inflate && coupon.inflate[restaurant.id] != null) {
      coupon.amount_cents = coupon.inflate[restaurant.id];
    }
    return { coupon, reason: validateCoupon(coupon, ctx) };
  });
  for (const { coupon, reason } of validPlatform) {
    if (reason) rejected.push({ coupon_id: coupon.id, reason, rule: 'R6' });
  }
  const usablePlatform = validPlatform.filter((v) => !v.reason).map((v) => v.coupon);

  // ---- R13 enumeration: merchant coupon 0/1 x platform coupon 0/1, R7 conflicts ----
  // A coupon that lists a rule id in mutually_exclusive_with cannot COMBINE with
  // that rule's discount in the same combo — the discount is zeroed for that combo,
  // not the whole combo skipped (so "WELCOME20 alone" is a legal, comparable combo).
  const combos = [];
  const merchantOptions = [null, ...usableMerchant];
  const platformOptions = [null, ...usablePlatform];
  for (const mc of merchantOptions) {
    for (const pc of platformOptions) {
      if (pc && mc && (pc.mutually_exclusive_with?.includes(mc.id) || mc.mutually_exclusive_with?.includes(pc.id))) continue;
      const tierD = (pc && pc.mutually_exclusive_with?.includes('R3')) ? 0 : tierDiscount;
      const newGuestD = (pc && pc.mutually_exclusive_with?.includes('R5')) ? 0 : newGuest;
      const mcDiscount = mc ? mc.amount_cents : 0;
      // goods_after_tier basis uses the tier discount that WOULD have applied
      // (20% of goods − tier discount; at the $7 tier that is 20% of $32.00).
      const pcDiscount = pc ? pcDiscountFor(pc, goods, base_promo, tierDiscount) : 0;
      // R15 allowance: platform subsidy layer, fixed amount, min base threshold
      const allowance = restaurant.allowance && base >= restaurant.allowance.threshold_cents
        ? restaurant.allowance.amount_cents : 0;
      let subtotal = goods + pack - tierD - mcDiscount - newGuestD - pcDiscount - allowance;
      // R10 delivery relief: goods >= threshold -> delivery fee waived, capped at fee
      const reliefApplies = restaurant.delivery_relief
        && goods >= restaurant.delivery_relief.threshold_cents;
      const deliveryFee = restaurant.delivery_fee_cents;
      const relief = reliefApplies ? Math.min(deliveryFee, restaurant.delivery_relief.amount_cents ?? deliveryFee) : 0;
      const payable = Math.max(0, subtotal + deliveryFee - relief);
      combos.push({
        merchantCoupon: mc, platformCoupon: pc, tierDiscount: tierD, newGuest: newGuestD, allowance,
        deliveryFee, relief, payable,
        // tie-break (R13): prefer the coupon expiring soonest
        earliestExpiry: Math.min(
          mc?.valid_until ? new Date(mc.valid_until).getTime() : Infinity,
          pc?.valid_until ? new Date(pc.valid_until).getTime() : Infinity,
        ),
      });
    }
  }
  if (combos.length === 0) throw new Error('no legal price combination (R13)');
  combos.sort((a, b) => (a.payable - b.payable) || (a.earliestExpiry - b.earliestExpiry));
  const best = combos[0];

  // ---- explain the coupons that lost: how much more would they have cost? ----
  // (R7 / R13: the engine shows its work — the runner-up coupon and its delta.)
  const allUsable = [
    ...usableMerchant.map((c) => ({ coupon: c, kind: 'merchant' })),
    ...usablePlatform.map((c) => ({ coupon: c, kind: 'platform' })),
  ];
  for (const { coupon } of allUsable) {
    const isChosen = (best.merchantCoupon && best.merchantCoupon.id === coupon.id)
      || (best.platformCoupon && best.platformCoupon.id === coupon.id);
    if (isChosen) continue;
    // Best legal combo that DOES use this coupon (alone if it excludes everything else).
    const alt = combos.filter((cb) =>
      (cb.merchantCoupon && cb.merchantCoupon.id === coupon.id)
      || (cb.platformCoupon && cb.platformCoupon.id === coupon.id));
    const altBest = alt.length ? alt[0] : null;
    if (altBest && altBest.payable > best.payable) {
      rejected.push({
        coupon_id: coupon.id, reason: 'MUTUALLY_EXCLUSIVE', rule: 'R7',
        costs_more_cents: altBest.payable - best.payable,
      });
    } else if (altBest) {
      rejected.push({ coupon_id: coupon.id, reason: 'NOT_BEST_COMBO', rule: 'R13' });
    }
  }

  // ---- R16 gift: free item when goods reach the threshold (adds item, no price) ----
  let gift = null;
  if (restaurant.gift && goods >= restaurant.gift.threshold_cents) {
    gift = { item_id: restaurant.gift.item_id, label: restaurant.gift.label };
  }

  // ---- build receipt lines ----
  lines.push({ label: 'Items subtotal', cents: goods, rule: null });
  if (pack > 0) lines.push({ label: 'Packing', cents: pack, rule: 'R11' });
  if (best.tierDiscount > 0) lines.push({
    label: `Spend $${(tier.threshold_cents / 100).toFixed(0)} · Save $${(tier.discount_cents / 100).toFixed(2)} tier`,
    cents: -best.tierDiscount, rule: 'R3',
  });
  if (best.merchantCoupon) {
    lines.push({ label: `${best.merchantCoupon.label}`, cents: -best.merchantCoupon.amount_cents, rule: 'R4' });
    applied.push('R4');
  }
  if (best.newGuest > 0) {
    lines.push({ label: 'New-guest credit', cents: -best.newGuest, rule: 'R5' });
    applied.push('R5');
  }
  if (best.platformCoupon) {
    const pc = best.platformCoupon;
    lines.push({ label: `${pc.label}`, cents: -pcDiscountFor(pc, goods, base_promo, best.tierDiscount), rule: pc.rule || 'R6' });
    applied.push(pc.rule || 'R6');
  }
  if (best.allowance > 0) {
    lines.push({ label: 'Platform allowance', cents: -best.allowance, rule: 'R15' });
    applied.push('R15');
  }
  lines.push({ label: 'Delivery fee', cents: best.deliveryFee, rule: null });
  if (best.relief > 0) {
    lines.push({ label: `Free delivery over $${(restaurant.delivery_relief.threshold_cents / 100).toFixed(0)}`, cents: -best.relief, rule: 'R10' });
    applied.push('R10');
  }
  if (best.tierDiscount > 0) applied.unshift('R3');

  const saved = lines.filter((l) => l.cents < 0).reduce((s, l) => s - l.cents, 0);

  // ---- R18 split suggestion (advisory only, never auto-executed) ----
  const split = suggestSplit({ cart, restaurant, wallet, goods, base, now });

  // ---- top-up hint (R1/R3凑单): gap to the next tier or to min order ----
  let topup_hint = null;
  const nextTier = [...(restaurant.tiers || [])]
    .filter((t) => base_promo < t.threshold_cents)
    .sort((a, b) => a.threshold_cents - b.threshold_cents)[0];
  if (nextTier) {
    const gap = nextTier.threshold_cents - base_promo;
    const suggested = (restaurant.menu || [])
      .filter((m) => m.available && m.price_cents <= gap + 500 && !m.excluded_from_promo)
      .sort((a, b) => a.price_cents - b.price_cents)
      .slice(0, 3)
      .map((m) => ({ id: m.id, name: m.name, price_cents: m.price_cents }));
    topup_hint = { gap_cents: gap, next_tier: nextTier, suggested_items: suggested };
  }

  return {
    blocked: false, payable: best.payable, saved_cents: saved,
    lines, applied, rejected, gift, split_suggestion: split, topup_hint,
    goods, pack, base, base_promo,
    chosen: {
      tier: tier ? { threshold_cents: tier.threshold_cents, discount_cents: tier.discount_cents } : null,
      merchant_coupon: best.merchantCoupon?.id || null,
      platform_coupon: best.platformCoupon?.id || null,
      new_guest_applied: best.newGuest > 0,
      delivery_relief_applied: best.relief > 0,
    },
  };
}

function pcDiscountFor(pc, goods, base_promo, tierDiscount = 0) {
  if (pc.percent) {
    // percent_basis: 'goods' (default) | 'base_promo' | 'goods_after_tier'
    // (WELCOME20 uses goods_after_tier: 20% of goods minus the tier discount it
    // replaces, per the coupon's own declared basis in the wallet data.)
    const basis = pc.percent_basis === 'base_promo' ? base_promo
      : pc.percent_basis === 'goods_after_tier' ? goods - tierDiscount : goods;
    return Math.round(basis * pc.percent / 100);
  }
  return pc.amount_cents || 0;
}

// R18: if the user holds two high-threshold platform coupons and the cart can be
// split into two orders each meeting a threshold, suggest it — never auto-execute.
function suggestSplit({ cart, restaurant, wallet, goods, now }) {
  const usable = (wallet.platform_coupons || []).filter((c) => {
    const basis = c.threshold_basis === 'goods' ? goods : goods; // split check uses goods
    return c.threshold_cents && c.threshold_cents > 0 && basis >= c.threshold_cents * 2
      && (!c.valid_until || now <= new Date(c.valid_until).getTime());
  });
  if (usable.length < 2 || cart.items.length < 2) return null;
  // naive split: sort items desc, greedily balance two baskets
  const items = cart.items.flatMap(({ id, qty }) =>
    Array.from({ length: qty }, () => restaurant.menu.find((m) => m.id === id)).filter(Boolean));
  if (items.length < 2) return null;
  const a = []; const b = [];
  let sa = 0; let sb = 0;
  for (const it of [...items].sort((x, y) => y.price_cents - x.price_cents)) {
    if (sa <= sb) { a.push(it); sa += it.price_cents; } else { b.push(it); sb += it.price_cents; }
  }
  const [c1, c2] = usable.slice(0, 2).sort((x, y) => x.threshold_cents - y.threshold_cents);
  if (sa < c1.threshold_cents || sb < c2.threshold_cents) return null;
  return {
    note: 'Splitting this cart into two orders could use two high-threshold coupons at once.',
    baskets: [
      { items: a.map((i) => i.name), goods_cents: sa, coupon: c1.id },
      { items: b.map((i) => i.name), goods_cents: sb, coupon: c2.id },
    ],
  };
}
