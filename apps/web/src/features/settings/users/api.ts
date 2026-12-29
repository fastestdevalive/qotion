import {
  AdminUsersListResponse,
  AdminUserSummary,
  RegistrationSettingsResponse,
  type UserId,
  type UserRole,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../common/api/index.ts";

export interface Pin {
  account: number;
  userId: UserId;
}

const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export const adminUsersApi = {
  list(pin: Pin): Promise<AdminUsersListResponse> {
    return api().client.get("/api/v1/admin/users", AdminUsersListResponse, pin);
  },
  create(pin: Pin, body: { name: string; email: string; password: string; role: UserRole }): Promise<AdminUserSummary> {
    return api().client.send("POST", "/api/v1/admin/users", body, AdminUserSummary, pin);
  },
  setRole(pin: Pin, targetId: UserId, role: UserRole): Promise<AdminUserSummary> {
    return api().client.send("PATCH", `/api/v1/admin/users/${targetId}/role`, { role }, AdminUserSummary, pin);
  },
  ban(pin: Pin, targetId: UserId, reason?: string): Promise<AdminUserSummary> {
    return api().client.send("POST", `/api/v1/admin/users/${targetId}/ban`, reason ? { reason } : {}, AdminUserSummary, pin);
  },
  unban(pin: Pin, targetId: UserId): Promise<AdminUserSummary> {
    return api().client.send("POST", `/api/v1/admin/users/${targetId}/unban`, {}, AdminUserSummary, pin);
  },
  revokeSessions(pin: Pin, targetId: UserId): Promise<void> {
    return api().client.send("POST", `/api/v1/admin/users/${targetId}/revoke-sessions`, {}, EmptyResponse, pin);
  },
  remove(pin: Pin, targetId: UserId): Promise<void> {
    return api().client.send("DELETE", `/api/v1/admin/users/${targetId}`, {}, EmptyResponse, pin);
  },
  getRegistrationSettings(pin: Pin): Promise<RegistrationSettingsResponse> {
    return api().client.get("/api/v1/admin/settings/registration", RegistrationSettingsResponse, pin);
  },
  updateRegistrationSettings(pin: Pin, allowPublicSignup: boolean): Promise<RegistrationSettingsResponse> {
    return api().client.send("PATCH", "/api/v1/admin/settings/registration", { allowPublicSignup }, RegistrationSettingsResponse, pin);
  },
};
