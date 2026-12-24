import assert from "node:assert/strict";
import { test } from "node:test";
import { schemaEscapesOf } from "./assert-migration-schema-scoped.mjs";

const found = (sql, target = "public") => schemaEscapesOf(sql, "x.sql", target).length;
const fn = (attribute, body = "BEGIN RETURN 1; END") =>
	`CREATE FUNCTION booking.f() RETURNS int\n  LANGUAGE plpgsql SECURITY DEFINER ${attribute} AS $$ ${body} $$;`;

test("SECURITY DEFINER の関数の search_path は、空にする場合だけ通す", () => {
	assert.equal(found(fn("SET search_path = ''")), 0);
	assert.equal(found(fn("SET search_path TO ''")), 0);
	assert.equal(found(fn("SET search_path = 'dev'")), 1);
	assert.equal(found(fn("SET search_path = dev")), 1);
	assert.equal(found(fn("SET search_path = '', dev")), 1);
});

test("空にした関数の中でも、対象外のスキーマの修飾は止める", () => {
	assert.equal(found(fn("SET search_path = ''", "BEGIN RETURN (SELECT 1 FROM dev.users); END")), 1);
	assert.equal(found(fn("SET search_path = ''", "BEGIN SET search_path = ''; RETURN 1; END")), 1);
});

test("関数の外の SET は、値が空でも止める", () => {
	assert.equal(found("SET search_path = '';"), 1);
	assert.equal(found("SET LOCAL search_path TO public;", "dev"), 1);
});

test("コメントと文字列の中は見ない", () => {
	assert.equal(found("-- dev.users への FK は張らない\nSELECT 'dev.users';"), 0);
});
