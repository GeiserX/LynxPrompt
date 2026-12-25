import { NextResponse } from "next/server";
import { getTemplateById } from "@/lib/data/templates";
import { prismaUsers } from "@/lib/db-users";
import { detectSensitiveData } from "@/lib/sensitive-data";
import {
  cleanBlueprintDescription,
  cleanBlueprintName,
  normalizeBlueprintType,
  retiredTypeError,
  skillContentError,
} from "@/lib/blueprint-rules";
import { contentChecksum } from "@/lib/content-checksum";
import { repositoryPathError, sanitizeRepositoryPath } from "@/lib/repository-path";
import { checkBlueprintLineCount } from "@/lib/subscription";
import { canEditBlueprint } from "@/lib/blueprint-access";
import { getVerifiedSession, requireSession } from "@/lib/api-auth";

// GET /api/blueprints/[id] - Get blueprint details
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const template = await getTemplateById(id);

    if (!template) {
      return NextResponse.json(
        { error: "Blueprint not found" },
        { status: 404 }
      );
    }

    // Ensure showcaseUrl is always returned (even if older codepaths didn't include it)
    // This fixes cases where the URL exists in Postgres but isn't serialized to clients.
    let showcaseUrl: string | null | undefined = (template as any).showcaseUrl;
    let currentVersion = 1;
    let publishedVersion: number | null = null;
    
    if (id.startsWith("bp_")) {
      const realId = id.replace("bp_", "");
      const row = await prismaUsers.userTemplate.findUnique({
        where: { id: realId },
        select: { showcaseUrl: true, currentVersion: true, publishedVersion: true },
      });
      if (showcaseUrl === undefined) {
        showcaseUrl = row?.showcaseUrl ?? null;
      }
      currentVersion = row?.currentVersion ?? 1;
      publishedVersion = row?.publishedVersion ?? null;
    } else {
      if (showcaseUrl === undefined) {
        showcaseUrl = null;
      }
    }

    const templateWithShowcase = { ...template, showcaseUrl, currentVersion, publishedVersion };

    let isOwner = false;

    const session = await getVerifiedSession(request);

    if (session?.user?.id) {
      if (templateWithShowcase.authorId === session.user.id) {
        isOwner = true;
      }
    }

    // Viewing a blueprint is not a download: the counter moves only in
    // POST /api/blueprints/[id]/download, which also deduplicates by IP.

    return NextResponse.json({
      ...templateWithShowcase,
      isOwner,
    });
  } catch (error) {
    console.error("Error fetching blueprint:", error);
    return NextResponse.json(
      { error: "Failed to fetch blueprint" },
      { status: 500 }
    );
  }
}

/**
 * Determine tier based on total word count (all content including comments/headers).
 */
function determineTier(content: string): "SHORT" | "INTERMEDIATE" | "LONG" | "SUPERLONG" {
  const wordCount = content.split(/\s+/).filter(Boolean).length;
  
  if (wordCount <= 200) return "SHORT";
  if (wordCount <= 800) return "INTERMEDIATE";
  if (wordCount <= 2500) return "LONG";
  return "SUPERLONG";
}

// PUT /api/blueprints/[id] - Update blueprint (owner only)
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireSession(request);
    if (auth instanceof NextResponse) return auth;
    const { session } = auth;

    const { id } = await params;
    
    // Only user templates can be edited
    if (!id.startsWith("bp_")) {
      return NextResponse.json(
        { error: "System blueprints cannot be edited" },
        { status: 403 }
      );
    }

    const realId = id.replace("bp_", "");

    // Check if user owns this blueprint
    const existingBlueprint = await prismaUsers.userTemplate.findUnique({
      where: { id: realId },
      select: {
        userId: true,
        currentVersion: true,
        content: true,
        isPublic: true,
        visibility: true,
        teamId: true,
        type: true,
        repositoryPath: true,
      },
    });

    if (!existingBlueprint) {
      return NextResponse.json(
        { error: "Blueprint not found" },
        { status: 404 }
      );
    }

    if (!(await canEditBlueprint(existingBlueprint, session.user.id))) {
      return NextResponse.json(
        { error: "You can only edit your own or your team's blueprints" },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { 
      name, 
      description, 
      content, 
      type, 
      category,
      tags, 
      isPublic, 
      showcaseUrl,
      repositoryPath, // Where `lynxp pull` writes the file; the wizard sends it on overwrite
      sensitiveDataAcknowledged = false, // User acknowledged sensitive data warning
      publishNewVersion = false, // If true, create a new version
      changelog, // Optional changelog for new version
    } = body;

    // Build update data
    const updateData: Record<string, unknown> = {};

    if (name !== undefined) {
      if (typeof name !== "string" || cleanBlueprintName(name).length < 3) {
        return NextResponse.json(
          { error: "Title must be at least 3 characters" },
          { status: 400 }
        );
      }
      updateData.name = cleanBlueprintName(name);
    }

    if (description !== undefined) {
      updateData.description = cleanBlueprintDescription(description);
    }

    if (content !== undefined) {
      if (typeof content !== "string" || content.trim().length < 10) {
        return NextResponse.json(
          { error: "Content must be at least 10 characters" },
          { status: 400 }
        );
      }
      // Same line cap as create, so an edit cannot grow past it
      const lineCheck = checkBlueprintLineCount(content);
      if (!lineCheck.valid) {
        return NextResponse.json(
          {
            error: `Blueprint exceeds maximum line limit. Your blueprint has ${lineCheck.lineCount.toLocaleString()} lines, but the maximum is ${lineCheck.maxLines.toLocaleString()} lines.`,
          },
          { status: 400 }
        );
      }
      updateData.content = content.trim();
      updateData.contentChecksum = contentChecksum(content);
      // Re-calculate tier when content changes
      updateData.tier = determineTier(content);
    }

    if (type !== undefined) {
      updateData.type = normalizeBlueprintType(type);
      // An old blueprint keeps its retired type; none may move into one
      const retiredError =
        updateData.type !== existingBlueprint.type ? retiredTypeError(updateData.type as string) : null;
      if (retiredError) {
        return NextResponse.json({ error: retiredError }, { status: 400 });
      }
      const skillError = skillContentError(
        updateData.type as string,
        typeof content === "string" ? content : existingBlueprint.content,
        typeof repositoryPath === "string" ? repositoryPath : null
      );
      if (skillError) {
        return NextResponse.json({ error: skillError }, { status: 400 });
      }
    }

    // A path stored under older rules stays while the edit does not change it
    if (repositoryPath !== undefined && repositoryPath !== existingBlueprint.repositoryPath) {
      const pathError = repositoryPathError(repositoryPath);
      if (pathError) {
        return NextResponse.json({ error: pathError }, { status: 400 });
      }
      updateData.repositoryPath = sanitizeRepositoryPath(repositoryPath);
    }

    if (category !== undefined) {
      const validCategories = ["web", "fullstack", "devops", "mobile", "saas", "data", "api", "other"];
      updateData.category = validCategories.includes(category) ? category : "other";
    }

    if (tags !== undefined && Array.isArray(tags)) {
      const validatedTags: string[] = [];
      for (const tag of tags.slice(0, 10)) {
        if (typeof tag === "string" && tag.trim().length > 0 && tag.trim().length <= 30) {
          validatedTags.push(tag.trim().toLowerCase());
        }
      }
      updateData.tags = validatedTags;
    }

    if (isPublic !== undefined) {
      updateData.isPublic = Boolean(isPublic);
      // Write visibility together with the public flag so the two always
      // match, even when two saves overlap. Publishing keeps teamId, so an
      // unpublished blueprint with a team goes back to TEAM and one without
      // goes to PRIVATE. A save that leaves it unpublished keeps TEAM or
      // PRIVATE as stored.
      updateData.visibility = updateData.isPublic
        ? "PUBLIC"
        : existingBlueprint.visibility !== "PUBLIC"
          ? existingBlueprint.visibility
          : existingBlueprint.teamId
            ? "TEAM"
            : "PRIVATE";
      // A PRIVATE blueprint keeps no team, as in the v1 PUT. Older rows made
      // private through the API may still carry one; drop it so a later
      // publish and unpublish cannot hand the blueprint back to that team.
      if (existingBlueprint.visibility === "PRIVATE" && existingBlueprint.teamId) {
        updateData.teamId = null;
      }
    }

    if (showcaseUrl !== undefined) {
      if (showcaseUrl && typeof showcaseUrl === "string" && showcaseUrl.trim()) {
        const trimmedUrl = showcaseUrl.trim();
        const candidate = /^https?:\/\//i.test(trimmedUrl)
          ? trimmedUrl
          : `https://${trimmedUrl}`;
        try {
          const url = new URL(candidate);
          updateData.showcaseUrl =
            url.protocol === "http:" || url.protocol === "https:"
              ? candidate
              : null;
        } catch {
          // Invalid URL, set to null
          updateData.showcaseUrl = null;
        }
      } else {
        updateData.showcaseUrl = null;
      }
    }

    // Check for sensitive data in public blueprints
    // Use the new content if provided, otherwise check if making existing content public
    const contentToCheck = content?.trim() || (await prismaUsers.userTemplate.findUnique({
      where: { id: realId },
      select: { content: true },
    }))?.content;

    const willBePublic = isPublic !== undefined ? Boolean(isPublic) : (await prismaUsers.userTemplate.findUnique({
      where: { id: realId },
      select: { isPublic: true },
    }))?.isPublic;

    if (willBePublic && contentToCheck && !sensitiveDataAcknowledged) {
      const sensitiveMatches = detectSensitiveData(contentToCheck);
      if (sensitiveMatches.length > 0) {
        return NextResponse.json(
          {
            error: "Sensitive data detected",
            requiresAcknowledgment: true,
            sensitiveData: sensitiveMatches,
            message: `Found ${sensitiveMatches.length} potential sensitive item(s). Please review and confirm you want to proceed.`,
          },
          { status: 409 } // Conflict - requires user action
        );
      }
    }

    // Check if content changed and if we should create a new version
    const contentChanged = content !== undefined && content.trim() !== existingBlueprint.content;
    const shouldCreateVersion = publishNewVersion && contentChanged;
    
    // Calculate new version number
    const newVersion = shouldCreateVersion ? existingBlueprint.currentVersion + 1 : existingBlueprint.currentVersion;
    
    // Add version info to update data if creating new version
    if (shouldCreateVersion) {
      updateData.currentVersion = newVersion;
      // If making public, also update publishedVersion
      const willBePublic = isPublic !== undefined ? Boolean(isPublic) : existingBlueprint.isPublic;
      if (willBePublic) {
        updateData.publishedVersion = newVersion;
      }
    }

    // Create the new version record in the same write as the blueprint update,
    // so currentVersion never points at a version row that does not exist
    if (shouldCreateVersion) {
      updateData.versions = {
        create: {
          version: newVersion,
          content: content.trim(),
          variables: undefined,
          changelog: changelog || null,
          isPublished: Boolean(updateData.isPublic ?? existingBlueprint.isPublic),
          createdBy: session.user.id,
        },
      };
    }

    // Update the blueprint
    const updatedBlueprint = await prismaUsers.userTemplate.update({
      where: { id: realId },
      data: updateData,
    });

    return NextResponse.json({
      success: true,
      blueprint: {
        id: `bp_${updatedBlueprint.id}`,
        name: updatedBlueprint.name,
        tier: updatedBlueprint.tier,
        category: updatedBlueprint.category,
        version: newVersion,
        versionCreated: shouldCreateVersion,
      },
    });
  } catch (error) {
    console.error("Error updating blueprint:", error);
    return NextResponse.json(
      { error: "Failed to update blueprint. Please try again." },
      { status: 500 }
    );
  }
}

// DELETE /api/blueprints/[id] - Delete blueprint (owner only)
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireSession(request);
    if (auth instanceof NextResponse) return auth;
    const { session } = auth;

    const { id } = await params;
    
    // Only user templates can be deleted
    if (!id.startsWith("bp_")) {
      return NextResponse.json(
        { error: "System blueprints cannot be deleted" },
        { status: 403 }
      );
    }

    const realId = id.replace("bp_", "");

    // The owner, or an admin of the team it is shared with
    const existingBlueprint = await prismaUsers.userTemplate.findUnique({
      where: { id: realId },
      select: { userId: true, visibility: true, teamId: true },
    });

    if (!existingBlueprint) {
      return NextResponse.json(
        { error: "Blueprint not found" },
        { status: 404 }
      );
    }

    if (!(await canEditBlueprint(existingBlueprint, session.user.id))) {
      return NextResponse.json(
        { error: "You can only delete your own or your team's blueprints" },
        { status: 403 }
      );
    }

    // Favorites and downloads point at the blueprint by a plain id with no
    // foreign key, so remove them with it. Versions cascade in the schema.
    // Download rows keep the id as the client sent it (bp_ prefix), favorites
    // keep the bare id; match both forms for downloads.
    await prismaUsers.$transaction([
      prismaUsers.templateDownload.deleteMany({
        where: { templateId: { in: [realId, `bp_${realId}`] }, templateType: "user" },
      }),
      prismaUsers.templateFavorite.deleteMany({ where: { templateId: realId, templateType: "user" } }),
      prismaUsers.userTemplate.delete({ where: { id: realId } }),
    ]);

    return NextResponse.json({
      success: true,
      message: "Blueprint deleted successfully",
    });
  } catch (error) {
    console.error("Error deleting blueprint:", error);
    return NextResponse.json(
      { error: "Failed to delete blueprint. Please try again." },
      { status: 500 }
    );
  }
}