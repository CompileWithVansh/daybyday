export default function ProtectedLoading() {
  return (
    <div className="p-4 max-w-md mx-auto space-y-4 animate-pulse">
      <div className="h-7 w-40 bg-pink-100 rounded-xl" />
      <div className="h-36 bg-pink-50 rounded-2xl border border-pink-100" />
      <div className="h-24 bg-pink-50 rounded-2xl border border-pink-100" />
      <div className="h-24 bg-pink-50 rounded-2xl border border-pink-100" />
    </div>
  );
}
