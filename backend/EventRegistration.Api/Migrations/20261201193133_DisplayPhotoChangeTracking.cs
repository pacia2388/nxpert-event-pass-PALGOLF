using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace EventRegistration.Api.Migrations
{
    /// <inheritdoc />
    public partial class DisplayPhotoChangeTracking : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "DisplayPhotoChangedAt",
                table: "Users",
                type: "datetime2",
                nullable: false,
                defaultValue: new DateTime(1, 1, 1, 0, 0, 0, 0, DateTimeKind.Unspecified));

            migrationBuilder.AddColumn<DateTime>(
                name: "DisplayPhotoChangedAt",
                table: "Registrations",
                type: "datetime2",
                nullable: false,
                defaultValue: new DateTime(1, 1, 1, 0, 0, 0, 0, DateTimeKind.Unspecified));

            // Preserve the version that existing local bundles saved for each display photo.
            migrationBuilder.Sql("UPDATE [Users] SET [DisplayPhotoChangedAt] = [FaceChangedAt] WHERE [PhotoUrl] IS NOT NULL");
            migrationBuilder.Sql("UPDATE [Registrations] SET [DisplayPhotoChangedAt] = [FaceChangedAt] WHERE [GuestPhoto] IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "DisplayPhotoChangedAt",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "DisplayPhotoChangedAt",
                table: "Registrations");
        }
    }
}
