import { type OrderRecord } from "../types.js";
import { OrderStatus } from "../shared/constants.js";

export function getParties(order: OrderRecord) {
  const isCreatorSelling = order.type === "SELL";
  return {
    buyerId: isCreatorSelling ? order.takerId : order.creatorId,
    sellerId: isCreatorSelling ? order.creatorId : order.takerId,
  };
}

export function orderNeedsActionFrom(
  order: OrderRecord,
  userId: number,
): boolean {
  const { buyerId, sellerId } = getParties(order);
  if (order.status === OrderStatus.Releasable) return buyerId === userId;
  if (order.status === OrderStatus.Refundable) return sellerId === userId;
  return true;
}