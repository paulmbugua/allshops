import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@allshops/database";

export function publishedAt(branchId: string): Prisma.ProductWhereInput {
  return {
    OR: [
      { limitToPublishedOutlets: false },
      { publishedOutlets: { some: { branchId } } },
      { organization: { businessType: { not: "RESTAURANT_CAFE" } } },
    ],
  };
}

export async function requirePublishedProducts(
  tx: Prisma.TransactionClient,
  organizationId: string,
  branchId: string,
  productIds: string[],
) {
  const hidden = await tx.product.findFirst({
    where: {
      organizationId,
      id: { in: productIds },
      NOT: publishedAt(branchId),
    },
    select: { name: true },
  });
  if (hidden)
    throw new ConflictException(
      `${hidden.name} is unavailable at this outlet.`,
    );
}
