-- Main-d'œuvre : incluse dans "total" (ce que doit le client), jamais dans le chiffre d'affaires des pièces
ALTER TABLE "Sale" ADD COLUMN "labor" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "paymentMethod" TEXT NOT NULL DEFAULT 'Espèces';
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_labor" CHECK ("labor" >= 0 AND "labor" <= "total");

-- Crédit ajouté à la main au compte d'un client
CREATE TABLE "ClientCredit" (
  "id" SERIAL NOT NULL,
  "requestId" TEXT,
  "clientId" INTEGER NOT NULL,
  "date" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "amount" DECIMAL(14,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "observation" TEXT NOT NULL DEFAULT '',
  "userId" INTEGER NOT NULL,
  CONSTRAINT "ClientCredit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClientCredit_values" CHECK ("amount" > 0),
  CONSTRAINT "ClientCredit_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ClientCredit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ClientCredit_requestId_key" ON "ClientCredit"("requestId");
CREATE INDEX "ClientCredit_clientId_idx" ON "ClientCredit"("clientId");

-- Achat d'où vient le prix de revient : le corriger corrige aussi la fiche et les bénéfices concernés
ALTER TABLE "Product" ADD COLUMN "costPurchaseId" INTEGER;
ALTER TABLE "SaleLine" ADD COLUMN "costPurchaseId" INTEGER;
CREATE INDEX "SaleLine_costPurchaseId_idx" ON "SaleLine"("costPurchaseId");

-- Retrouve ce lien pour les données antérieures (aussi utilisé après la restauration d'une ancienne sauvegarde)
CREATE FUNCTION link_purchase_costs() RETURNS void LANGUAGE sql AS $$
  UPDATE "Product" p SET "costPurchaseId" = x."purchaseId"
  FROM (SELECT DISTINCT ON ("productId") "productId", "purchaseId", "finalUnitPrice", "unitPrice" FROM "PurchaseLine"
        ORDER BY "productId", "purchaseId" DESC, "id" DESC) x
  WHERE x."productId" = p."id" AND x."finalUnitPrice" = p."finalPurchasePrice" AND x."unitPrice" = p."purchasePrice"
    AND p."costPurchaseId" IS NULL;
  UPDATE "SaleLine" l SET "costPurchaseId" = (
    SELECT u."id" FROM "PurchaseLine" pl JOIN "Purchase" u ON u."id" = pl."purchaseId" JOIN "Sale" s ON s."id" = l."saleId"
    WHERE pl."productId" = l."productId" AND pl."finalUnitPrice" = l."unitCost" AND u."date" <= s."date"
    ORDER BY u."id" DESC LIMIT 1)
  WHERE l."costPurchaseId" IS NULL;
$$;
SELECT link_purchase_costs();
