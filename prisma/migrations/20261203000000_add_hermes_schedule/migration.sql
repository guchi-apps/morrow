-- AlterTable
ALTER TABLE `HermesSession` ADD COLUMN `scheduleId` VARCHAR(40) NULL;

-- CreateTable
CREATE TABLE `HermesSchedule` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(60) NOT NULL,
    `prompt` TEXT NOT NULL,
    `daysMask` INTEGER NOT NULL,
    `hour` INTEGER NOT NULL,
    `minute` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `armedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `proposalId` VARCHAR(40) NULL,
    `lastRunKey` VARCHAR(24) NULL,
    `lastRunAt` DATETIME(3) NULL,
    `lastStatus` VARCHAR(16) NULL,
    `lastError` VARCHAR(160) NULL,
    `lastSessionId` VARCHAR(128) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `HermesSchedule_proposalId_key`(`proposalId`),
    INDEX `HermesSchedule_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `HermesSchedule` ADD CONSTRAINT `HermesSchedule_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

