/* The household-database schema version this build of the application can run against. Must equal the
 * highest supabase/tenant/NNNN_*.sql (asserted by tests/unit/tenancy-config.test.ts). The router refuses a
 * household database at any other version (TENANT_UPGRADE_REQUIRED) instead of running queries whose
 * tables or functions may differ. */
export const TENANT_SCHEMA_VERSION = 4;  // 0004_experimental_anomaly (0003_live_hardware_dashboard; Phase 5: 0002_phase5_incident_responses)
