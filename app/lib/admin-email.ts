/** Admin ist, wer mit einer E-Mail aus ADMIN_EMAILS registriert und dort noch steht (KONZEPT 8.3). */
export function isAdminEmail(email: string): boolean {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .includes(email);
}
