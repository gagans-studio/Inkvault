// テストは決まった名前で動かす（本番の名前は INKVAULT_OWNER_NAME で決める）
process.env.INKVAULT_TIMEZONE ??= "Asia/Tokyo";
process.env.INKVAULT_OWNER_NAME ??= "オーナーさん";
process.env.INKVAULT_TASK_PREFIX ??= "TASK";
process.env.INKVAULT_EXTRA_UNITS ??= "my-*.service";
