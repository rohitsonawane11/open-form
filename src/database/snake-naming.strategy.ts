import { DefaultNamingStrategy } from 'typeorm';
import type { NamingStrategyInterface, Table } from 'typeorm';

const snake = (value: string): string =>
  value
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/**
 * PRD §10: "UUID IDs, UTC timestamptz, snake_case columns."
 *
 * TypeORM's default turns a `publicationVersion` property into a
 * `publicationVersion` column — a quoted mixed-case identifier that every
 * hand-written query then has to quote too. This derives `publication_version`
 * instead.
 *
 * Table names still come from the explicit name on each `@Entity()`; only
 * columns, joins, indexes and constraints are derived here.
 */
export class SnakeNamingStrategy
  extends DefaultNamingStrategy
  implements NamingStrategyInterface
{
  tableName(className: string, customName?: string): string {
    return customName ?? snake(className);
  }

  columnName(
    propertyName: string,
    customName: string | undefined,
    embeddedPrefixes: string[],
  ): string {
    const prefix = embeddedPrefixes.map(snake).join('_');
    return (prefix ? `${prefix}_` : '') + (customName ?? snake(propertyName));
  }

  relationName(propertyName: string): string {
    return snake(propertyName);
  }

  joinColumnName(relationName: string, referencedColumnName: string): string {
    return snake(`${relationName}_${referencedColumnName}`);
  }

  joinTableName(first: string, second: string, firstProperty: string): string {
    return snake(`${first}_${firstProperty.replace(/\./gi, '_')}_${second}`);
  }

  joinTableColumnName(
    tableName: string,
    propertyName: string,
    columnName?: string,
  ): string {
    return snake(`${tableName}_${columnName ?? propertyName}`);
  }

  classTableInheritanceParentColumnName(
    parentTableName: unknown,
    parentTableIdPropertyName: unknown,
  ): string {
    return snake(
      `${parentTableName as string}_${parentTableIdPropertyName as string}`,
    );
  }

  eagerJoinRelationAlias(alias: string, propertyPath: string): string {
    return `${alias}__${propertyPath.replace('.', '_')}`;
  }

  indexName(tableOrName: Table | string, columns: string[]): string {
    const table =
      typeof tableOrName === 'string' ? tableOrName : tableOrName.name;
    return `idx_${table}_${columns.map(snake).join('_')}`;
  }
}
