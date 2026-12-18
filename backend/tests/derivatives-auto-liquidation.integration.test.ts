import { describe, expect, it } from "vitest";
import * as trading from "../src/lib/p2pTrading.js";

function matchedFuture(tag: string) {
  trading.depositMargin(`${tag}-long`, 1000);
  trading.depositMargin(`${tag}-short`, 1000);
  const long = trading.createDerivativeOrder({
    userId: `${tag}-long`, kind: "future", quantityKwh: 100,
    strikePrice: 10, marginPerKwh: 2,
  });
  trading.createDerivativeOrder({
    userId: `${tag}-short`, kind: "future", quantityKwh: 100,
    strikePrice: 10, marginPerKwh: 2,
  });
  trading.runDerivativeMatching();
  expect(trading.getDerivativeOrder(long.id)?.status).toBe("matched");
  return long;
}

describe("auto-liquidation on margin breach (#1328)", () => {
  it("does not liquidate a healthy position", () => {
    const long = matchedFuture("healthy1328");
    const check = trading.checkMargin(long.id, 10);
    expect(check.marginRatio).toBeCloseTo(0.2);
    expect(check.liquidated).toBe(false);
    expect(trading.getDerivativeOrder(long.id)?.status).toBe("matched");
  });

  it("liquidates below maintenance margin, distributes proceeds, emits event", () => {
    const long = matchedFuture("breach1328");
    const events: trading.LiquidationTriggeredEvent[] = [];
    const off = trading.onLiquidationTriggered((e) => events.push(e));
    const check = trading.checkMargin(long.id, 8.5);
    off();
    expect(check.liquidated).toBe(true);
    expect(check.marginRatio).toBeLessThan(trading.MAINTENANCE_MARGIN_RATIO);
    expect(check.event).toMatchObject({
      positionId: long.id, liquidationPrice: 8.5, proceedsXlm: 50,
    });
    expect(events).toHaveLength(1);
    expect(trading.getDerivativeOrder(long.id)?.status).toBe("liquidated");
    // Owner: 1000 - 150 loss = 850, nothing locked. Counterparty gains 150.
    expect(trading.getMarginAccount("breach1328-long")).toMatchObject({
      balanceXlm: 850, lockedXlm: 0,
    });
    expect(trading.getMarginAccount("breach1328-short")).toMatchObject({
      balanceXlm: 1150, lockedXlm: 0,
    });
  });

  it("oracle price update triggers check on matched positions", () => {
    const long = matchedFuture("oracle1328");
    const checks = trading.onOraclePriceUpdate(8);
    const mine = checks.find((c) => c.positionId === long.id);
    expect(mine?.liquidated).toBe(true);
    expect(trading.getLiquidationEvents().some((e) => e.positionId === long.id)).toBe(true);
  });
});
