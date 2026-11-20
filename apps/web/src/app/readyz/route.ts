import { proxyToGateway } from "@/lib/gateway-proxy";

export const dynamic = "force-dynamic";

export {
  proxyToGateway as GET,
  proxyToGateway as POST,
  proxyToGateway as PUT,
  proxyToGateway as PATCH,
  proxyToGateway as DELETE,
};
