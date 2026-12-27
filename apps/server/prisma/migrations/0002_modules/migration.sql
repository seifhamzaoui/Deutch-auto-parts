ALTER TABLE "Session" ADD COLUMN "profitUntil" TIMESTAMPTZ(3);
ALTER TABLE "Product" ADD COLUMN "searchText" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Purchase" ADD COLUMN "requestId" TEXT;
ALTER TABLE "Sale" ADD COLUMN "requestId" TEXT;
ALTER TABLE "Payment" ADD COLUMN "requestId" TEXT;
CREATE UNIQUE INDEX "Purchase_requestId_key" ON "Purchase"("requestId");
CREATE UNIQUE INDEX "Sale_requestId_key" ON "Sale"("requestId");
CREATE UNIQUE INDEX "Payment_requestId_key" ON "Payment"("requestId");
ALTER TABLE "SaleReturn" ADD COLUMN "amount" DECIMAL(14,2) NOT NULL;
ALTER TABLE "SaleReturn" DROP CONSTRAINT "SaleReturn_values";
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_values" CHECK ("amount" >= 0 AND "refunded" >= 0 AND "refunded" <= "amount");
CREATE TABLE "Setting" (
  "key" TEXT NOT NULL,
  "value" JSONB NOT NULL,
  CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);
