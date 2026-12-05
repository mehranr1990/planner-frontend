import { NotesScreen } from "@/features/notes/notes-screen";
export default async function NotePage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <NotesScreen noteId={id} />; }
