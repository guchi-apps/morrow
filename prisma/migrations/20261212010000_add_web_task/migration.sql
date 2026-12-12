-- CreateTable
CREATE TABLE `WebTask` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(128) NOT NULL,
    `callId` VARCHAR(128) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `sourceId` VARCHAR(64) NULL,
    `status` VARCHAR(16) NOT NULL,
    `args` JSON NULL,
    `host` VARCHAR(253) NULL,
    `url` VARCHAR(1000) NULL,
    `workerSessionId` VARCHAR(128) NULL,
    `errorCode` VARCHAR(32) NULL,
    `fetchedAt` DATETIME(3) NULL,
    `reportedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `WebTask_userId_sessionId_idx`(`userId`, `sessionId`),
    INDEX `WebTask_userId_status_idx`(`userId`, `status`),
    INDEX `WebTask_createdAt_idx`(`createdAt`),
    UNIQUE INDEX `WebTask_userId_sessionId_callId_key`(`userId`, `sessionId`, `callId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `WebTask` ADD CONSTRAINT `WebTask_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

