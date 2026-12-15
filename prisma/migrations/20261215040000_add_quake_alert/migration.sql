-- AlterTable
ALTER TABLE `WeatherPlace` ADD COLUMN `quakeNotify` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `QuakeSetting` (
    `userId` VARCHAR(191) NOT NULL,
    `notifyHome` BOOLEAN NOT NULL DEFAULT true,
    `notifyCurrent` BOOLEAN NOT NULL DEFAULT true,
    `currentLatitude` DOUBLE NULL,
    `currentLongitude` DOUBLE NULL,
    `currentMunicipalityCode` VARCHAR(8) NULL,
    `currentName` VARCHAR(40) NULL,
    `currentAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `QuakeAlert` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(20) NOT NULL,
    `kind` VARCHAR(12) NOT NULL,
    `placeLabel` VARCHAR(120) NOT NULL,
    `intensity` VARCHAR(4) NOT NULL,
    `epicenter` VARCHAR(40) NULL,
    `magnitude` VARCHAR(8) NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reportedAt` DATETIME(3) NULL,

    INDEX `QuakeAlert_userId_createdAt_idx`(`userId`, `createdAt`),
    UNIQUE INDEX `QuakeAlert_userId_eventId_kind_key`(`userId`, `eventId`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `QuakeSetting` ADD CONSTRAINT `QuakeSetting_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `QuakeAlert` ADD CONSTRAINT `QuakeAlert_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
