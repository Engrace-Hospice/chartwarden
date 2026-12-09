import { buildDrizzleM23WriteService } from "../routes/write-service-drizzle";
import { createM23BillsOutsidePort } from "../tenant-clearinghouse/register";
import { buildTransferNoticeService } from "./transfer-notice-service";

type M23Db = Parameters<typeof buildDrizzleM23WriteService>[0];
type M23WritePorts = NonNullable<Parameters<typeof buildDrizzleM23WriteService>[1]>;
type TransferNoticePorts = NonNullable<Parameters<typeof buildTransferNoticeService>[1]>;

/** The production NOE/NOTR write-service binding shared by the API composition root and its route qualification. */
export function buildM23ApplicationNoticeWriteService(db: M23Db, ports: M23WritePorts) {
  return buildDrizzleM23WriteService(db, {
    ...ports,
    billsOutside: ports.billsOutside ?? createM23BillsOutsidePort(),
  });
}

/** The production transfer-notice binding shared by the API composition root and its route qualification. */
export function buildM23ApplicationTransferNoticeService(
  db: Parameters<typeof buildTransferNoticeService>[0],
  ports: TransferNoticePorts,
) {
  return buildTransferNoticeService(db, {
    ...ports,
    billsOutside: ports.billsOutside ?? createM23BillsOutsidePort(),
  });
}
