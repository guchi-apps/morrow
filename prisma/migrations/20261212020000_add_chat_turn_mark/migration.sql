-- AlterTable
ALTER TABLE `HermesSession` ADD COLUMN `resultReportedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `ChatTurnMark` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(128) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `mailMessageId` VARCHAR(320) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ChatTurnMark_userId_mailMessageId_idx`(`userId`, `mailMessageId`),
    UNIQUE INDEX `ChatTurnMark_userId_sessionId_at_key`(`userId`, `sessionId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ChatTurnMark` ADD CONSTRAINT `ChatTurnMark_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

