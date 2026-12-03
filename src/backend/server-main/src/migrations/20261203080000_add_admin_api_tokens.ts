/**
 * @file 20261203080000_add_admin_api_tokens.ts
 * @description 新增管理员个人访问令牌表（admin_api_token）与外部写入幂等记录表（api_idempotency_record），不改变现有业务表结构。
 */
import { Migration } from '@mikro-orm/migrations'

export class Migration20261203080000_add_admin_api_tokens extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table "admin_api_token" ("id" uuid not null, "admin_user_id" uuid not null, "name" text not null, "token_prefix" text not null, "token_hash" text not null, "scopes" text[] not null, "expires_at" timestamptz null, "last_used_at" timestamptz null, "revoked_at" timestamptz null, "created_at" timestamptz not null, constraint "admin_api_token_pkey" primary key ("id"));`,
    )
    this.addSql(`create index "admin_api_token_admin_user_id_index" on "admin_api_token" ("admin_user_id");`)
    this.addSql(
      `alter table "admin_api_token" add constraint "admin_api_token_token_hash_unique" unique ("token_hash");`,
    )
    this.addSql(`create index "admin_api_token_expires_at_index" on "admin_api_token" ("expires_at");`)
    this.addSql(
      `alter table "admin_api_token" add constraint "admin_api_token_admin_user_id_foreign" foreign key ("admin_user_id") references "admin_user" ("id") on update cascade on delete cascade;`,
    )

    this.addSql(
      `create table "api_idempotency_record" ("id" uuid not null, "scope" text not null, "idempotency_key" text not null, "payload_hash" text not null, "resource_id" text not null, "created_at" timestamptz not null, constraint "api_idempotency_record_pkey" primary key ("id"));`,
    )
    this.addSql(`create index "api_idempotency_record_created_at_index" on "api_idempotency_record" ("created_at");`)
    this.addSql(
      `alter table "api_idempotency_record" add constraint "api_idempotency_record_scope_idempotency_key_unique" unique ("scope", "idempotency_key");`,
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "api_idempotency_record" cascade;`)
    this.addSql(`drop table if exists "admin_api_token" cascade;`)
  }
}
