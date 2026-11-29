-- AlterTable
ALTER TABLE `HermesSession` ADD COLUMN `mailMessageId` VARCHAR(320) NULL;

-- CreateIndex
CREATE INDEX `HermesSession_userId_mailMessageId_idx` ON `HermesSession`(`userId`, `mailMessageId`);
