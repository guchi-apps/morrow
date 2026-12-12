-- CreateTable
CREATE TABLE `SecretaryEvent` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(40) NOT NULL,
    `dedupeKey` VARCHAR(200) NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `refId` VARCHAR(120) NULL,
    `isSleep` BOOLEAN NOT NULL DEFAULT false,
    `pushKind` VARCHAR(40) NULL,
    `notifiedAt` DATETIME(3) NULL,
    `readAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SecretaryEvent_userId_type_occurredAt_idx`(`userId`, `type`, `occurredAt`),
    INDEX `SecretaryEvent_createdAt_idx`(`createdAt`),
    UNIQUE INDEX `SecretaryEvent_userId_dedupeKey_key`(`userId`, `dedupeKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SecretaryEvent` ADD CONSTRAINT `SecretaryEvent_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
