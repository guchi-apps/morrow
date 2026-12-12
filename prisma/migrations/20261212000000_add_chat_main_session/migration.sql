-- AlterTable
ALTER TABLE `HermesSession` ADD COLUMN `kind` VARCHAR(16) NOT NULL DEFAULT 'archive',
    ADD COLUMN `lastTurnAt` DATETIME(3) NULL,
    ADD COLUMN `inputChars` INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX `HermesSession_userId_kind_createdAt_idx` ON `HermesSession`(`userId`, `kind`, `createdAt`);

-- CreateTable
CREATE TABLE `ChatWorkNote` (
    `userId` VARCHAR(191) NOT NULL,
    `body` TEXT NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ChatWorkNote` ADD CONSTRAINT `ChatWorkNote_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
