import Link from 'next/link';

export default function SignUpPage() {
  return <main className="min-h-screen flex items-center justify-center bg-[#FAF7F3] px-5">
    <section className="max-w-md rounded-2xl bg-white p-8 shadow-lg text-[#3E2723]">
      <h1 className="text-2xl font-bold">Request an account</h1>
      <p className="mt-3">Department accounts are created by the system administrator after your identity and role are verified. Visit the department office or contact them to request access.</p>
      <div className="mt-6 flex gap-4"><Link className="underline" href="/contact">Contact the department</Link><Link className="underline" href="/auth/signin">Sign in</Link></div>
    </section>
  </main>;
}
