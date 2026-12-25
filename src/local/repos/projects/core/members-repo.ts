import type { ProjectMember } from "@/data/project-domain";
import type { MemberRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import { requireLiveProject } from "./project-repo";
import { isSelfId, readProjectFacts } from "./reads";
import { LOCAL_PERSON } from "./rows";
import { changeProject } from "./write";

const CAPACITY_MAX_HOURS = 168;

/*
 * Members of a local Project: exactly one, the local person, role owner. Capacity is real (for that person); changing
 * roles, removing someone or leaving needs a second person or would orphan the Project, so they refuse.
 */
export function createLocalMemberRepository(db: LocalDb, ctx: LocalRepoContext): MemberRepository {
  async function memberOf(projectId: string, capacityHours: number | null): Promise<ProjectMember> {
    const facts = (await readProjectFacts(db, ctx, [projectId])).get(projectId)!;
    return { person: LOCAL_PERSON, email: "", role: "owner", capacityHours, openTasks: facts.forYou };
  }
  const refuse = (feature: string) => async (): Promise<never> => {
    throw new LocalUnavailableError(feature);
  };

  return {
    async list(projectId) {
      const row = await requireLiveProject(db, projectId);
      return [await memberOf(projectId, row.capacityHours)];
    },

    setRole: refuse("project-member-roles"),
    removalPreview: refuse("project-member-removal"),
    remove: refuse("project-member-removal"),
    leave: refuse("project-member-leave"),

    async setCapacity(projectId, personId, hours) {
      if (!isSelfId(personId)) throw new LocalUnavailableError("project-member-capacity-others");
      if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > CAPACITY_MAX_HOURS)) {
        throw new RepositoryError("invalid", "capacity");
      }
      const row = await changeProject(db, ctx, projectId, (next) => {
        next.capacityHours = hours;
      });
      return memberOf(projectId, row.capacityHours);
    },
  };
}
