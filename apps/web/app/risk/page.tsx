import { redirect } from "next/navigation";

/** Former standalone Risk map — calculations now live on the Moon panel. */
export default function RiskRedirectPage() {
  redirect("/");
}
