-- Le stock peut devenir négatif : stock final = stock existant + entrées - sorties
ALTER TABLE "Product" DROP CONSTRAINT "Product_values";
ALTER TABLE "Product" ADD CONSTRAINT "Product_values" CHECK
  ("purchasePrice" >= 0 AND "finalPurchasePrice" >= 0 AND "salePrice" >= 0);

-- Versement d'un client, rattaché ou non à une facture
ALTER TABLE "Payment" ADD COLUMN "saleId" INTEGER;
ALTER TABLE "Payment" ADD COLUMN "paymentMethod" TEXT NOT NULL DEFAULT 'Espèces';
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Payment_saleId_idx" ON "Payment"("saleId");

-- Règlement des factures d'achat : comptes fournisseurs, séparés des comptes clients
ALTER TABLE "Purchase" ADD COLUMN "settlement" TEXT NOT NULL DEFAULT 'Comptant';
ALTER TABLE "Purchase" ADD COLUMN "paidAtPurchase" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Purchase" ADD COLUMN "settlementNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_settlement" CHECK
  ("paidAtPurchase" >= 0 AND "settlement" IN ('Comptant', 'Versement', 'Crédit'));
CREATE TABLE "SupplierPayment" (
  "id" SERIAL NOT NULL,
  "requestId" TEXT,
  "supplierId" INTEGER NOT NULL,
  "purchaseId" INTEGER,
  "date" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "amount" DECIMAL(14,2) NOT NULL,
  "observation" TEXT NOT NULL DEFAULT '',
  "userId" INTEGER NOT NULL,
  CONSTRAINT "SupplierPayment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupplierPayment_values" CHECK ("amount" > 0),
  CONSTRAINT "SupplierPayment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SupplierPayment_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SupplierPayment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SupplierPayment_requestId_key" ON "SupplierPayment"("requestId");
CREATE INDEX "SupplierPayment_supplierId_idx" ON "SupplierPayment"("supplierId");
CREATE INDEX "SupplierPayment_purchaseId_idx" ON "SupplierPayment"("purchaseId");

-- Données antérieures (aussi utilisé après la restauration d'une ancienne sauvegarde) :
-- achats considérés comme réglés, et code PIN des Bénéfices repris s'il était le seul
CREATE FUNCTION upgrade_settlements() RETURNS void LANGUAGE sql AS $$
  UPDATE "Purchase" p SET "paidAtPurchase" = COALESCE((SELECT SUM(l."quantity" * l."unitPrice") FROM "PurchaseLine" l WHERE l."purchaseId" = p."id"), 0)
  WHERE p."settlement" = 'Comptant';
  INSERT INTO "Setting" ("key", "value") SELECT 'stockPin', to_jsonb("profitPinHash") FROM "User" WHERE "role" = 'OWNER' AND "profitPinHash" IS NOT NULL
  ON CONFLICT ("key") DO NOTHING;
$$;
SELECT upgrade_settlements();
