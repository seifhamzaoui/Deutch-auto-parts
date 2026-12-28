-- Deux brouillons indépendants. Aucun lien avec le stock, les achats ni les ventes.
CREATE TABLE "OrderDraft" (
  "id" SERIAL NOT NULL,
  "requestId" TEXT,
  "inStock" BOOLEAN NOT NULL DEFAULT false,
  "designation" TEXT NOT NULL,
  "brand" TEXT NOT NULL DEFAULT '',
  "oem" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "manufacturer" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "vehicle" TEXT NOT NULL DEFAULT '',
  "quantity" INTEGER NOT NULL,
  "observation" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" INTEGER NOT NULL,
  CONSTRAINT "OrderDraft_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderDraft_values" CHECK ("quantity" > 0),
  CONSTRAINT "OrderDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "OrderDraft_requestId_key" ON "OrderDraft"("requestId");
CREATE TABLE "SpecialOrder" (
  "id" SERIAL NOT NULL,
  "requestId" TEXT,
  "client" TEXT NOT NULL,
  "designation" TEXT NOT NULL,
  "brand" TEXT NOT NULL DEFAULT '',
  "oem" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "manufacturer" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "vehicle" TEXT NOT NULL DEFAULT '',
  "quantity" INTEGER NOT NULL,
  "observation" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" INTEGER NOT NULL,
  CONSTRAINT "SpecialOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SpecialOrder_values" CHECK ("quantity" > 0),
  CONSTRAINT "SpecialOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SpecialOrder_requestId_key" ON "SpecialOrder"("requestId");
