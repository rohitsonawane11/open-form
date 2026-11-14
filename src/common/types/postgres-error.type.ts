export type PostgresError = Error & {
  code?: string;
  constraint?: string;
  /** e.g. 'Failing row contains (...)' or 'Key (slug)=(x) already exists.' */
  detail?: string;
  table?: string;
  column?: string;
};
