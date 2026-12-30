// The wording of the AI usage screen's money, kept out of the JSX so it can be tested. Every amount is
// rupees, and no dollar figure is shown anywhere. The server sends rupees (never converts here); the
// provider's own currency stays in the API payload's `original`.
import { formatInr } from '../../utils/money';

/** The low-balance banner sentence, in rupees. */
export const balanceMessage = (balance) => (
    `AI provider balance is ${formatInr(balance?.inr)}. Screening pauses at ${formatInr(0)}; paused jobs resume automatically after a top-up.`
);

/** "₹12.45/M in · ₹49.80/M out" from a model's `pricingInr` (rupees per million tokens). */
export const modelRateText = (pricingInr) => (
    pricingInr?.unpriced ? 'price unknown' : `${formatInr(pricingInr?.input)}/M in · ${formatInr(pricingInr?.output)}/M out`
);
