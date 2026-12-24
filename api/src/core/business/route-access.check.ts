import { Injectable, OnModuleInit, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { ACCESS_RULE_KEY, type AccessRule } from './access.rule';

const GUARDED = /^\/?v1\/(admin|business|partner)(\/|$)/;

/**
 * #2194 店向けと運営の口に «誰が来てよいか» の付け忘れが 1 つでもあれば、起動させない。
 *
 * 【設計】レビューでは見つからない。付け忘れた口は «誰でも通れる» だけで、普段の動きは正しく見える。
 */
@Injectable()
export class RouteAccessCheck implements OnModuleInit {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  onModuleInit(): void {
    const missing = this.listRoutes().flatMap(({ name, path, rule }) => {
      if (!rule) return [`${name}: 誰が来てよいかが付いていない`];
      if (
        rule.kind === 'permission' &&
        !/:(storeId|organizationId)\b/.test(path)
      )
        return [`${name}: パスに :storeId か :organizationId が要る`];
      return [];
    });
    if (missing.length > 0) {
      throw new Error(`BUSINESS_ROUTE_WITHOUT_ACCESS\n${missing.join('\n')}`);
    }
  }

  /** 店向けの口の一覧。«別の店の ID を渡すと 404» を全部の口で試すテストもここを読む */
  listRoutes(): {
    name: string;
    method: string;
    path: string;
    rule: AccessRule | undefined;
  }[] {
    return this.discovery.getControllers().flatMap(({ metatype, instance }) => {
      if (!metatype || !instance) return [];
      const prefix = firstPath(Reflect.getMetadata(PATH_METADATA, metatype));
      const prototype = Object.getPrototypeOf(instance) as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      return this.scanner.getAllMethodNames(prototype).flatMap((method) => {
        const handler = prototype[method];
        const verb = Reflect.getMetadata(METHOD_METADATA, handler) as
          | RequestMethod
          | undefined;
        if (verb === undefined) return [];
        const path = [
          prefix,
          firstPath(Reflect.getMetadata(PATH_METADATA, handler)),
        ]
          .map((part) => part.replace(/^\/+|\/+$/g, ''))
          .filter(Boolean)
          .join('/');
        if (!GUARDED.test(path)) return [];
        return [
          {
            name: `${metatype.name}.${method} (${RequestMethod[verb]} /${path})`,
            method: RequestMethod[verb],
            path: `/${path}`,
            rule: this.reflector.getAllAndOverride<AccessRule | undefined>(
              ACCESS_RULE_KEY,
              [handler, metatype],
            ),
          },
        ];
      });
    });
  }
}

const firstPath = (path: unknown): string =>
  String((Array.isArray(path) ? path[0] : path) ?? '');
