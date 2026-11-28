namespace EventRegistration.Api.Models;

// The "UserFields" section of user-fields.json: optional profile fields, on or off per installation.
public class UserFieldOptions
{
    public const int DepartmentMaxLength = 100;
    public const int JobRoleMaxLength = 200;
    public const int GenderMaxLength = 10;

    public UserFieldToggle Department { get; set; } = new();
    public UserFieldToggle JobRole { get; set; } = new();
    public UserFieldToggle Gender { get; set; } = new();
}

// Values the optional Gender field accepts (blank = not given).
public static class Genders
{
    public const string Male = "Male";
    public const string Female = "Female";
    public static readonly string[] All = [Male, Female];
}

public class UserFieldToggle
{
    public bool Enabled { get; set; }
}
